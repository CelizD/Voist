import { ListenSessionStatus } from '@prisma/client';

/**
 * Reglas de tiempo de OneListen (plan F06, págs. 30–31 y 82). Todo es función pura del estado guardado
 * y de la hora del servidor: el cliente nunca decide cuánto lleva escuchado.
 */
export const AHEAD_MS = 8000; // nunca se autorizan más de ~2 fragmentos por delante de la reproducción real
export const STALE_MS = 30_000; // sin latidos ni fragmentos → se considera pausada
export const RESUME_WINDOW_MS = 120_000; // pausada más tiempo que esto → caduca
export const HARD_CAP_MS = 60 * 60 * 1000; // tope absoluto desde el inicio, además de la duración
export const FINISH_TOLERANCE_MS = 3000;
export const MIN_START_MS = 0;

export interface ClockSession {
  status: ListenSessionStatus;
  accumulatedMs: number;
  resumedAt: Date | null;
  lastSeenAt: Date;
  pausedAt: Date | null;
  expiresAt: Date;
}

/** Milisegundos realmente reproducidos según el servidor. */
export function elapsedMs(s: Pick<ClockSession, 'status' | 'accumulatedMs' | 'resumedAt'>, now: Date): number {
  if (s.status !== 'ACTIVE' || !s.resumedAt) return s.accumulatedMs;
  return s.accumulatedMs + Math.max(0, now.getTime() - s.resumedAt.getTime());
}

export type Settled = Partial<Omit<ClockSession, 'expiresAt'>> & { consumedAt?: Date };

/**
 * Lleva la sesión al estado que le corresponde a `now` (transiciones por tiempo):
 * ACTIVA sin latidos → PAUSADA (al último latido); tiempo escuchado ≥ duración → CONSUMIDA;
 * PAUSADA fuera de la ventana de reanudación, o pasado el tope → EXPIRADA.
 * Devuelve null si no hay cambios.
 */
export function settle(s: ClockSession, durationMs: number, now: Date): Settled | null {
  if (s.status === 'CONSUMED' || s.status === 'EXPIRED') return null;
  let cur = { ...s };
  let changed = false;

  if (cur.status === 'ACTIVE' && cur.resumedAt && now.getTime() - cur.lastSeenAt.getTime() > STALE_MS) {
    const upTo = cur.lastSeenAt.getTime();
    cur = {
      ...cur, status: 'PAUSED', accumulatedMs: cur.accumulatedMs + Math.max(0, upTo - cur.resumedAt.getTime()),
      resumedAt: null, pausedAt: cur.lastSeenAt,
    };
    changed = true;
  }
  if (elapsedMs(cur, now) >= durationMs) {
    return { status: 'CONSUMED', accumulatedMs: Math.min(elapsedMs(cur, now), durationMs), resumedAt: null, pausedAt: cur.pausedAt, consumedAt: now };
  }
  const tooOld = now.getTime() > cur.expiresAt.getTime();
  const windowGone = cur.status === 'PAUSED' && cur.pausedAt && now.getTime() - cur.pausedAt.getTime() > RESUME_WINDOW_MS;
  if (tooOld || windowGone) {
    return { status: 'EXPIRED', accumulatedMs: cur.accumulatedMs, resumedAt: null, pausedAt: cur.pausedAt ?? now };
  }
  return changed ? { status: cur.status, accumulatedMs: cur.accumulatedMs, resumedAt: cur.resumedAt, pausedAt: cur.pausedAt } : null;
}

export const segmentStarts = (segmentsMs: number[]): number[] => {
  let t = 0;
  return segmentsMs.map((d) => { const s = t; t += d; return s; });
};

/** Índice del fragmento que contiene `ms` (acotado al último). */
export function segmentAt(segmentsMs: number[], ms: number): number {
  const starts = segmentStarts(segmentsMs);
  let idx = 0;
  for (let i = 0; i < starts.length; i++) if (starts[i] <= ms) idx = i;
  return idx;
}

/** Último fragmento que el servidor autoriza ahora: comienza antes de «reproducido + AHEAD_MS». */
export function lastAllowedSegment(segmentsMs: number[], elapsed: number): number {
  const starts = segmentStarts(segmentsMs);
  let last = 0;
  for (let i = 0; i < starts.length; i++) if (starts[i] < elapsed + AHEAD_MS) last = i;
  return last;
}

/** Primer fragmento aún servible: el que se está oyendo (y el anterior, por si falla una petición). */
export const firstAllowedSegment = (segmentsMs: number[], elapsed: number) => Math.max(0, segmentAt(segmentsMs, elapsed) - 1);

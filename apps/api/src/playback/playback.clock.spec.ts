import {
  AHEAD_MS, RESUME_WINDOW_MS, STALE_MS, ClockSession, elapsedMs, firstAllowedSegment, lastAllowedSegment, segmentAt, settle,
} from './playback.clock';

const t0 = new Date('2026-01-01T00:00:00Z');
const at = (ms: number) => new Date(t0.getTime() + ms);
const active = (over: Partial<ClockSession> = {}): ClockSession => ({
  status: 'ACTIVE', accumulatedMs: 0, resumedAt: t0, lastSeenAt: t0, pausedAt: null, expiresAt: at(10 * 3600_000), ...over,
});
const SEG = [4000, 4000, 2000]; // 10 s

describe('reloj de OneListen', () => {
  it('el tiempo corre solo mientras está ACTIVA', () => {
    expect(elapsedMs(active(), at(3000))).toBe(3000);
    expect(elapsedMs(active({ status: 'PAUSED', accumulatedMs: 2500, resumedAt: null }), at(99_000))).toBe(2500);
  });

  it('autoriza como máximo ~2 fragmentos por delante del ritmo real', () => {
    expect(lastAllowedSegment(SEG, 0)).toBe(1); // 0 y 1; el 2 empieza en 8000 = límite
    expect(lastAllowedSegment(SEG, 1)).toBe(2);
    expect(lastAllowedSegment(SEG, 9000)).toBe(2);
    const long = Array(50).fill(4000);
    for (const e of [0, 10_000, 33_000]) {
      const last = lastAllowedSegment(long, e);
      expect(last * 4000).toBeLessThan(e + AHEAD_MS);
      expect((last + 1) * 4000).toBeGreaterThanOrEqual(e + AHEAD_MS);
    }
  });

  it('segmentAt y firstAllowedSegment (sin volver atrás)', () => {
    expect(segmentAt(SEG, 0)).toBe(0);
    expect(segmentAt(SEG, 4000)).toBe(1);
    expect(segmentAt(SEG, 99_000)).toBe(2);
    expect(firstAllowedSegment(SEG, 9000)).toBe(1);
    expect(firstAllowedSegment(SEG, 100)).toBe(0);
  });

  describe('settle', () => {
    it('sin cambios mientras haya latidos recientes', () => {
      expect(settle(active({ lastSeenAt: at(4000) }), 10_000, at(5000))).toBeNull();
    });
    it('ACTIVA sin latidos → PAUSADA al último latido (no cuenta el silencio)', () => {
      const r = settle(active({ lastSeenAt: at(5000) }), 100_000, at(5000 + STALE_MS + 1))!;
      expect(r.status).toBe('PAUSED');
      expect(r.accumulatedMs).toBe(5000);
      expect(r.pausedAt).toEqual(at(5000));
    });
    it('PAUSADA más allá de la ventana → EXPIRADA', () => {
      const p = active({ status: 'PAUSED', resumedAt: null, accumulatedMs: 3000, pausedAt: t0 });
      expect(settle(p, 100_000, at(RESUME_WINDOW_MS - 1))).toBeNull();
      expect(settle(p, 100_000, at(RESUME_WINDOW_MS + 1))!.status).toBe('EXPIRED');
    });
    it('tiempo escuchado ≥ duración → CONSUMIDA', () => {
      const r = settle(active({ lastSeenAt: at(10_000) }), 10_000, at(10_500))!;
      expect(r.status).toBe('CONSUMED');
      expect(r.consumedAt).toBeDefined();
    });
    it('pasado el tope absoluto → EXPIRADA', () => {
      expect(settle(active({ expiresAt: at(1000), lastSeenAt: at(1500) }), 100_000, at(2000))!.status).toBe('EXPIRED');
    });
    it('CONSUMIDA y EXPIRADA son finales', () => {
      expect(settle(active({ status: 'CONSUMED' }), 10, at(1e9))).toBeNull();
      expect(settle(active({ status: 'EXPIRED' }), 10, at(1e9))).toBeNull();
    });
  });
});

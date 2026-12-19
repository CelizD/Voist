/**
 * Puntuación de "Para ti": interacción con decaimiento por antigüedad (estilo "hot").
 * Una escucha pesa 1, un like 2 y una respuesta 3; la antigüedad (horas) la atenúa de forma suave.
 */
export function discoverScore(p: { playCount: number; likeCount: number; replyCount: number; createdAt: Date }, now: number): number {
  const ageH = Math.max(0, (now - p.createdAt.getTime()) / 3_600_000);
  const engagement = 1 + p.playCount + 2 * p.likeCount + 3 * p.replyCount;
  return engagement / Math.pow(ageH + 2, 1.5);
}

export interface DiscoverCursor { t: number; s: number; id: string }

export const encodeCursor = (c: DiscoverCursor) => Buffer.from(JSON.stringify(c)).toString('base64url');

export function decodeCursor(raw: string): DiscoverCursor | null {
  try {
    const c = JSON.parse(Buffer.from(raw, 'base64url').toString());
    return typeof c.t === 'number' && typeof c.s === 'number' && typeof c.id === 'string' ? c : null;
  } catch {
    return null;
  }
}

/** Orden total y estable: mayor puntuación primero; a igualdad, id ascendente. */
export const afterCursor = (s: number, id: string, c: DiscoverCursor) => s < c.s || (s === c.s && id > c.id);

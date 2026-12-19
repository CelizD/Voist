import { afterCursor, decodeCursor, discoverScore, encodeCursor } from './feed.util';

const NOW = Date.parse('2026-01-10T12:00:00Z');
const post = (hoursAgo: number, plays = 0, likes = 0, replies = 0) => ({
  playCount: plays, likeCount: likes, replyCount: replies, createdAt: new Date(NOW - hoursAgo * 3_600_000),
});

describe('feed.util', () => {
  it('más interacción puntúa más; más antigüedad puntúa menos', () => {
    expect(discoverScore(post(1, 10), NOW)).toBeGreaterThan(discoverScore(post(1, 0), NOW));
    expect(discoverScore(post(1, 5), NOW)).toBeGreaterThan(discoverScore(post(48, 5), NOW));
    expect(discoverScore(post(1, 0, 0, 1), NOW)).toBeGreaterThan(discoverScore(post(1, 0, 1, 0), NOW)); // respuesta > like
    expect(discoverScore(post(1, 0, 1, 0), NOW)).toBeGreaterThan(discoverScore(post(1, 1, 0, 0), NOW)); // like > escucha
  });
  it('una publicación nueva sin interacción no queda enterrada frente a una vieja muy popular', () => {
    expect(discoverScore(post(0.1), NOW)).toBeGreaterThan(discoverScore(post(24 * 10, 20), NOW));
  });
  it('el cursor es reversible y rechaza basura', () => {
    const c = { t: NOW, s: 0.5, id: 'abc' };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    expect(decodeCursor('###')).toBeNull();
    expect(decodeCursor(Buffer.from('{"t":1}').toString('base64url'))).toBeNull();
  });
  it('afterCursor da un orden total sin repetir ni saltar', () => {
    const c = { t: 0, s: 1, id: 'm' };
    expect(afterCursor(0.5, 'a', c)).toBe(true);
    expect(afterCursor(1, 'n', c)).toBe(true);
    expect(afterCursor(1, 'm', c)).toBe(false);
    expect(afterCursor(1, 'a', c)).toBe(false);
    expect(afterCursor(2, 'z', c)).toBe(false);
  });
});

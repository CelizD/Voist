import { groupNotifications, GROUP_WINDOW_MS, NotifRow } from './group';
import { linkFor } from './links';

const t0 = new Date('2026-01-10T12:00:00Z').getTime();
let n = 0;
const row = (over: Partial<NotifRow> & { ago?: number } = {}): NotifRow => ({
  id: `n${++n}`, type: 'LIKE', code: null, postId: 'p1', replyId: null,
  createdAt: new Date(t0 - (over.ago ?? 0)), readAt: null,
  actor: { id: `a${n}`, username: `u${n}`, displayName: null }, post: { id: 'p1', title: 't' }, ...over,
});

describe('groupNotifications (F10.13)', () => {
  it('junta los me gusta de la misma publicación y deja aparte los de otra', () => {
    const g = groupNotifications([row(), row({ ago: 1000 }), row({ postId: 'p2', ago: 2000 }), row({ ago: 3000 })]);
    expect(g.map((x) => x.rows.length)).toEqual([3, 1]);
    expect(g[0].head.id).toBe('n1'); // manda el más reciente
  });

  it('no mezcla avisos separados más de 24 h', () => {
    const g = groupNotifications([row(), row({ ago: GROUP_WINDOW_MS - 1 }), row({ ago: GROUP_WINDOW_MS + 60_000 })]);
    expect(g.map((x) => x.rows.length)).toEqual([2, 1]);
  });

  it('agrupa nuevos seguidores y me gusta de una misma respuesta; el resto no se agrupa', () => {
    const g = groupNotifications([
      row({ type: 'FOLLOW', postId: null }), row({ type: 'FOLLOW', postId: null, ago: 10 }),
      row({ type: 'REPLY_LIKE', postId: null, replyId: 'r1' }), row({ type: 'REPLY_LIKE', postId: null, replyId: 'r1', ago: 5 }),
      row({ type: 'REPLY', replyId: 'r1' }), row({ type: 'REPLY', replyId: 'r1', ago: 5 }),
      row({ type: 'MENTION' }), row({ type: 'MENTION', ago: 5 }),
      row({ type: 'SECURITY', code: 'NEW_LOGIN', actor: null, postId: null }),
    ]);
    expect(g.map((x) => x.rows.length)).toEqual([2, 2, 1, 1, 1, 1, 1]);
  });
});

describe('linkFor (F10.11)', () => {
  it('lleva a rutas de la app y nunca a una URL externa', () => {
    expect(linkFor({ type: 'LIKE', postId: 'p1' })).toBe('/p/p1');
    expect(linkFor({ type: 'REPLY', postId: 'p1', replyId: 'r1' })).toBe('/replies/r1');
    expect(linkFor({ type: 'REPLY', postId: 'p1' })).toBe('/p/p1');
    expect(linkFor({ type: 'FOLLOW', username: 'bob' })).toBe('/u/bob');
    expect(linkFor({ type: 'FOLLOW' })).toBe('/notifications');
    expect(linkFor({ type: 'MESSAGE', conversationId: 'c1' })).toBe('/chats/c1');
    expect(linkFor({ type: 'SECURITY' })).toBe('/notifications');
  });
});

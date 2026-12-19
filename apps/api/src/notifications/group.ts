/** Una fila de la bandeja tal como la devuelve la base de datos. */
export interface NotifRow {
  id: string;
  type: string;
  code: string | null;
  postId: string | null;
  replyId: string | null;
  createdAt: Date;
  readAt: Date | null;
  actor: { id: string; username: string; displayName: string | null } | null;
  post: { id: string; title: string | null } | null;
}

export const GROUP_WINDOW_MS = 24 * 3600 * 1000;
export const MAX_GROUP_ACTORS = 3;

/** Qué avisos se agrupan (F10.13): «a 5 personas les gustó tu audio», «3 personas empezaron a seguirte». */
const groupKey = (r: NotifRow): string | null =>
  r.type === 'LIKE' && r.postId ? `LIKE:${r.postId}`
    : r.type === 'REPLY_LIKE' && r.replyId ? `REPLY_LIKE:${r.replyId}`
      : r.type === 'FOLLOW' ? 'FOLLOW'
        : null;

export interface Grouped<T extends NotifRow = NotifRow> {
  head: T; // el más reciente: de él salen el tipo, la publicación y la fecha
  rows: T[];
}

/**
 * Agrupa avisos similares de una página, de más reciente a más antiguo. Un grupo solo junta avisos separados
 * como mucho 24 h del más reciente, para que «le gustó» de la semana pasada no se mezcle con el de hoy.
 * El resto de avisos se queda como están. Mantiene el orden de aparición.
 */
export function groupNotifications<T extends NotifRow>(rows: T[]): Grouped<T>[] {
  const out: Grouped<T>[] = [];
  const open = new Map<string, Grouped<T>[]>();
  for (const r of rows) {
    const key = groupKey(r);
    if (!key) { out.push({ head: r, rows: [r] }); continue; }
    const mine = open.get(key) ?? [];
    const g = mine.find((x) => x.head.createdAt.getTime() - r.createdAt.getTime() <= GROUP_WINDOW_MS);
    if (g) { g.rows.push(r); continue; }
    const fresh: Grouped<T> = { head: r, rows: [r] };
    mine.push(fresh);
    open.set(key, mine);
    out.push(fresh);
  }
  return out;
}

import { BadRequestException, Injectable } from '@nestjs/common';
import { FollowStatus, Prisma } from '@prisma/client';
import { InteractionsService } from '../interactions/interactions.service';
import { PostsService } from '../posts/posts.service';
import { PrismaService } from '../prisma/prisma.service';
import { afterCursor, decodeCursor, discoverScore, encodeCursor } from './feed.util';

const AUTHOR_SELECT = { id: true, username: true, displayName: true } satisfies Prisma.UserSelect;
const DISCOVER_WINDOW_DAYS = 14;
const DISCOVER_CANDIDATES = 300;
const clampLimit = (n?: number) => Math.min(Math.max(Number(n) || 20, 1), 50);

@Injectable()
export class FeedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posts: PostsService,
    private readonly interactions: InteractionsService,
  ) {}

  /** Lo más reciente de quien sigo (aceptado). Se excluyen mis propias publicaciones y las cuentas silenciadas. */
  async following(viewerId: string, cursor?: string, limit?: number) {
    const take = clampLimit(limit);
    const where: Prisma.PostWhereInput = {
      AND: [
        PostsService.visibleWhere(viewerId),
        { authorId: { not: viewerId } },
        { author: { followers: { some: { followerId: viewerId, status: FollowStatus.ACCEPTED } } } },
        { author: { mutedBy: { none: { muterId: viewerId } } } },
      ],
    };
    const rows = await this.prisma.post.findMany({
      where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1,
      include: { author: { select: AUTHOR_SELECT } },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const items = rows.slice(0, take);
    return {
      items: await this.annotate(viewerId, items),
      nextCursor: rows.length > take ? items[items.length - 1].id : null,
    };
  }

  /**
   * "Para ti": publicaciones recientes ordenadas por interacción con decaimiento. Sin sesión solo ve lo público.
   * Con sesión se excluyen las propias, las silenciadas y los OneListen que ya no se pueden escuchar.
   * El cursor fija el instante de cálculo, así la paginación no se reordena mientras se desplaza.
   */
  async discover(viewerId: string | undefined, cursor?: string, limit?: number, category?: string) {
    const take = clampLimit(limit);
    const c = cursor ? decodeCursor(cursor) : null;
    if (cursor && !c) throw new BadRequestException('Cursor no válido');
    const asOf = c?.t ?? Date.now();

    const and: Prisma.PostWhereInput[] = [
      PostsService.visibleWhere(viewerId),
      { createdAt: { gte: new Date(asOf - DISCOVER_WINDOW_DAYS * 86_400_000), lte: new Date(asOf) } },
    ];
    if (category) and.push({ category });
    if (viewerId) {
      and.push(
        { authorId: { not: viewerId } },
        { author: { mutedBy: { none: { muterId: viewerId } } } },
        { listenSessions: { none: { userId: viewerId, status: { in: ['CONSUMED', 'EXPIRED'] } } } },
      );
    }
    const candidates = await this.prisma.post.findMany({
      where: { AND: and }, orderBy: { createdAt: 'desc' }, take: DISCOVER_CANDIDATES,
      include: { author: { select: AUTHOR_SELECT } },
    });
    const ranked = candidates
      .map((p) => ({ p, s: discoverScore(p, asOf) }))
      .sort((a, b) => b.s - a.s || (a.p.id < b.p.id ? -1 : 1))
      .filter((x) => !c || afterCursor(x.s, x.p.id, c));
    const page = ranked.slice(0, take);
    const last = page[page.length - 1];
    return {
      items: await this.annotate(viewerId, page.map((x) => x.p)),
      nextCursor: ranked.length > take && last ? encodeCursor({ t: asOf, s: last.s, id: last.p.id }) : null,
    };
  }

  /** Añade a cada publicación lo que el espectador ya hizo con ella (sin exponer sesiones ni claves). */
  private async annotate(viewerId: string | undefined, rows: Parameters<PostsService['view']>[0][]) {
    const views = await this.posts.viewMany(viewerId, rows);
    if (!viewerId || rows.length === 0) return views;
    const ids = rows.map((r) => r.id);
    const [liked, saved, canReply, sessions, history] = await Promise.all([
      this.interactions.likedSet(viewerId, ids),
      this.interactions.savedSet(viewerId, ids),
      this.posts.canReplyIds(viewerId, rows),
      this.prisma.listenSession.findMany({ where: { userId: viewerId, postId: { in: ids } }, select: { postId: true, status: true } }),
      this.prisma.playHistory.findMany({ where: { userId: viewerId, postId: { in: ids } }, select: { postId: true, completed: true } }),
    ]);
    const st = new Map(sessions.map((s) => [s.postId, s.status]));
    const done = new Map(history.map((h) => [h.postId, h.completed]));
    return rows.map((p, i) => ({
      ...views[i],
      viewer: {
        liked: liked.has(p.id),
        saved: saved.has(p.id),
        canReply: canReply.has(p.id),
        listened: done.has(p.id),
        locked: p.listenMode === 'ONE_LISTEN' && ['CONSUMED', 'EXPIRED'].includes(st.get(p.id) ?? ''),
      },
    }));
  }
}

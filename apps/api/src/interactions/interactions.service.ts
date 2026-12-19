import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException,
} from '@nestjs/common';
import { Prisma, ProcessingStatus } from '@prisma/client';
import { StorageService } from '../audio/storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PostsService } from '../posts/posts.service';
import { PrismaService } from '../prisma/prisma.service';

const AUTHOR_SELECT = { id: true, username: true, displayName: true } satisfies Prisma.UserSelect;
const REPLY_URL_TTL_S = 300;
export const MAX_REPLIES_PER_DAY = 100;
/** Profundidad máxima de un hilo (0 = respuesta a la publicación). Más abajo se cuelga del mismo nivel. */
export const MAX_REPLY_DEPTH = 4;
const clampLimit = (n?: number) => Math.min(Math.max(Number(n) || 20, 1), 50);

@Injectable()
export class InteractionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posts: PostsService,
    private readonly storage: StorageService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Quien no puede responder según la configuración de la autora recibe 403. */
  private async assertCanReply(userId: string, post: { id: string; authorId: string; replyPolicy: string }) {
    if (!(await this.posts.canReplyIds(userId, [post])).has(post.id)) {
      throw new ForbiddenException(post.replyPolicy === 'NOBODY' ? 'La autora no permite respuestas en este audio' : 'Solo quienes siguen a la autora pueden responder');
    }
  }

  /** Publicación que esta persona puede ver (misma regla única de visibilidad), o 404. */
  private async visiblePost(viewerId: string, postId: string) {
    const post = await this.prisma.post.findFirst({ where: { AND: [{ id: postId }, PostsService.visibleWhere(viewerId)] } });
    if (!post) throw new NotFoundException('Publicación no encontrada');
    return post;
  }

  // ───────────────────────── me gusta ─────────────────────────

  /** Idempotente y a prueba de dobles toques simultáneos: el contador solo sube si el like se creó de verdad. */
  async like(userId: string, postId: string) {
    const target = await this.visiblePost(userId, postId);
    const { likes, created } = await this.prisma.$transaction(async (tx) => {
      const made = await tx.like.createMany({ data: [{ userId, postId }], skipDuplicates: true });
      const post = made.count === 1
        ? await tx.post.update({ where: { id: postId }, data: { likeCount: { increment: 1 } }, select: { likeCount: true } })
        : await tx.post.findUniqueOrThrow({ where: { id: postId }, select: { likeCount: true } });
      return { likes: post.likeCount, created: made.count === 1 };
    });
    if (created) await this.notifications.notify({ userId: target.authorId, actorId: userId, type: 'LIKE', postId });
    return { liked: true, likes };
  }

  async unlike(userId: string, postId: string) {
    await this.visiblePost(userId, postId);
    const likes = await this.prisma.$transaction(async (tx) => {
      const removed = await tx.like.deleteMany({ where: { userId, postId } });
      const post = removed.count > 0
        ? await tx.post.update({ where: { id: postId }, data: { likeCount: { decrement: removed.count } }, select: { likeCount: true } })
        : await tx.post.findUniqueOrThrow({ where: { id: postId }, select: { likeCount: true } });
      return post.likeCount;
    });
    return { liked: false, likes };
  }

  /** Publicaciones que me gustaron, de la más reciente a la más antigua; solo las que aún puedo ver. */
  async myLikes(userId: string, cursor?: string, limit?: number) {
    const take = clampLimit(limit);
    const rows = await this.prisma.like.findMany({
      where: { userId, post: PostsService.visibleWhere(userId) },
      orderBy: [{ createdAt: 'desc' }, { postId: 'desc' }], take: take + 1,
      include: { post: { include: { author: { select: AUTHOR_SELECT } } } },
      ...(cursor ? { cursor: { userId_postId: { userId, postId: cursor } }, skip: 1 } : {}),
    });
    const items = rows.slice(0, take);
    return {
      items: (await this.posts.viewMany(userId, items.map((r) => r.post))).map((v) => ({ ...v, viewer: { liked: true } })),
      nextCursor: rows.length > take ? items[items.length - 1].postId : null,
    };
  }

  /** Cuáles de estas publicaciones me gustan (para marcar el corazón en listas). */
  // ───────────────────────── guardados ─────────────────────────

  async save(userId: string, postId: string) {
    await this.visiblePost(userId, postId);
    await this.prisma.savedPost.createMany({ data: [{ userId, postId }], skipDuplicates: true });
    return { saved: true };
  }

  /** Quitar un guardado no exige ver aún la publicación: siempre se puede limpiar la lista. */
  async unsave(userId: string, postId: string) {
    await this.prisma.savedPost.deleteMany({ where: { userId, postId } });
    return { saved: false };
  }

  async mySaved(userId: string, cursor?: string, limit?: number) {
    const take = clampLimit(limit);
    const rows = await this.prisma.savedPost.findMany({
      where: { userId, post: PostsService.visibleWhere(userId) },
      orderBy: [{ createdAt: 'desc' }, { postId: 'desc' }], take: take + 1,
      include: { post: { include: { author: { select: AUTHOR_SELECT } } } },
      ...(cursor ? { cursor: { userId_postId: { userId, postId: cursor } }, skip: 1 } : {}),
    });
    const items = rows.slice(0, take);
    const [liked, canReply] = await Promise.all([this.likedSet(userId, items.map((r) => r.postId)), this.posts.canReplyIds(userId, items.map((r) => r.post))]);
    const views = await this.posts.viewMany(userId, items.map((r) => r.post));
    return {
      items: views.map((v) => ({ ...v, viewer: { liked: liked.has(v.id), saved: true, canReply: canReply.has(v.id) } })),
      nextCursor: rows.length > take ? items[items.length - 1].postId : null,
    };
  }

  async savedSet(userId: string | undefined, postIds: string[]): Promise<Set<string>> {
    if (!userId || postIds.length === 0) return new Set();
    const rows = await this.prisma.savedPost.findMany({ where: { userId, postId: { in: postIds } }, select: { postId: true } });
    return new Set(rows.map((r) => r.postId));
  }

  async likedSet(userId: string | undefined, postIds: string[]): Promise<Set<string>> {
    if (!userId || postIds.length === 0) return new Set();
    const rows = await this.prisma.like.findMany({ where: { userId, postId: { in: postIds } }, select: { postId: true } });
    return new Set(rows.map((r) => r.postId));
  }

  // ───────────────────────── respuestas de voz ─────────────────────────

  /** Respuesta que esta persona puede ver (publicación visible, autora activa y sin bloqueos), o 404. */
  private async visibleReply(viewerId: string, replyId: string) {
    const reply = await this.prisma.reply.findFirst({
      where: {
        id: replyId, deletedAt: null,
        author: { deletedAt: null, NOT: { OR: [{ blocksMade: { some: { blockedId: viewerId } } }, { blockedBy: { some: { blockerId: viewerId } } }] } },
        post: PostsService.visibleWhere(viewerId),
      },
    });
    if (!reply) throw new NotFoundException('Respuesta no encontrada');
    return reply;
  }

  /** Respuesta de voz a una publicación. */
  async createReply(authorId: string, postId: string, assetId: string) {
    const post = await this.visiblePost(authorId, postId);
    await this.assertCanReply(authorId, post);
    const reply = await this.insertReply(authorId, post.id, assetId, null, 0);
    await this.notifications.notify({ userId: post.authorId, actorId: authorId, type: 'REPLY', postId: post.id, replyId: reply.id });
    return this.replyView(reply, false);
  }

  /**
   * Respuesta a una respuesta: cuelga de ella (hilos anidados hasta [MAX_REPLY_DEPTH]; a partir de ahí
   * se pone como hermana de la última). Avisa a quien se contestó y, si es otra persona, al autor de la publicación.
   */
  async createThreadReply(authorId: string, replyId: string, assetId: string) {
    const target = await this.visibleReply(authorId, replyId);
    const parentPost = await this.prisma.post.findUniqueOrThrow({ where: { id: target.postId } });
    await this.assertCanReply(authorId, parentPost);
    const atLimit = target.depth >= MAX_REPLY_DEPTH;
    const reply = await this.insertReply(
      authorId, target.postId, assetId, atLimit ? target.parentId : target.id, atLimit ? target.depth : target.depth + 1,
    );
    await this.notifications.notify({ userId: target.authorId, actorId: authorId, type: 'REPLY', postId: target.postId, replyId: reply.id });
    const post = await this.prisma.post.findUnique({ where: { id: target.postId }, select: { authorId: true } });
    if (post && post.authorId !== target.authorId) {
      await this.notifications.notify({ userId: post.authorId, actorId: authorId, type: 'REPLY', postId: target.postId, replyId: reply.id });
    }
    return this.replyView(reply, false);
  }

  private async insertReply(authorId: string, postId: string, assetId: string, parentId: string | null, depth: number) {
    const asset = await this.prisma.audioAsset.findUnique({ where: { id: assetId } });
    if (!asset || asset.ownerId !== authorId || asset.purpose !== 'REPLY') throw new BadRequestException('Audio no válido');
    if (asset.status !== ProcessingStatus.READY || !asset.key || !asset.durationMs) {
      throw new BadRequestException('El audio aún no está procesado');
    }
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const today = await this.prisma.reply.count({ where: { authorId, createdAt: { gte: startOfDay } } });
    if (today >= MAX_REPLIES_PER_DAY) {
      throw new HttpException(`Límite de ${MAX_REPLIES_PER_DAY} respuestas por día`, HttpStatus.TOO_MANY_REQUESTS);
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const r = await tx.reply.create({
          data: {
            postId, authorId, assetId: asset.id, audioKey: asset.key!, durationMs: asset.durationMs!,
            waveform: asset.waveform ?? undefined, parentId, depth,
          },
          include: { author: { select: AUTHOR_SELECT } },
        });
        await tx.post.update({ where: { id: postId }, data: { replyCount: { increment: 1 } } });
        if (parentId) await tx.reply.update({ where: { id: parentId }, data: { childCount: { increment: 1 } } });
        return r;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Ese audio ya es una respuesta');
      throw e;
    }
  }

  /** Respuestas visibles: sin borradas, sin cuentas eliminadas y sin personas bloqueadas en ninguno de los dos sentidos. */
  async listReplies(viewerId: string, postId: string, cursor?: string, limit?: number, sort: 'oldest' | 'top' = 'oldest') {
    await this.visiblePost(viewerId, postId);
    const take = clampLimit(limit);
    const rows = await this.prisma.reply.findMany({
      where: {
        postId, deletedAt: null, parentId: null,
        author: {
          deletedAt: null,
          NOT: { OR: [{ blocksMade: { some: { blockedId: viewerId } } }, { blockedBy: { some: { blockerId: viewerId } } }] },
        },
      },
      orderBy: sort === 'top'
        ? [{ likeCount: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }]
        : [{ createdAt: 'asc' }, { id: 'asc' }],
      take: take + 1,
      include: { author: { select: AUTHOR_SELECT } },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const items = rows.slice(0, take);
    const liked = await this.repliesLikedSet(viewerId, items.map((r) => r.id));
    return { items: items.map((r) => this.replyView(r, liked.has(r.id))), nextCursor: rows.length > take ? items[items.length - 1].id : null };
  }

  /** Respuestas directas a una respuesta (un nivel del hilo), en orden cronológico. */
  async listThread(viewerId: string, replyId: string, cursor?: string, limit?: number) {
    const parent = await this.visibleReply(viewerId, replyId);
    const take = clampLimit(limit);
    const rows = await this.prisma.reply.findMany({
      where: {
        parentId: parent.id, deletedAt: null,
        author: {
          deletedAt: null,
          NOT: { OR: [{ blocksMade: { some: { blockedId: viewerId } } }, { blockedBy: { some: { blockerId: viewerId } } }] },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: take + 1,
      include: { author: { select: AUTHOR_SELECT } },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const items = rows.slice(0, take);
    const liked = await this.repliesLikedSet(viewerId, items.map((r) => r.id));
    return { items: items.map((r) => this.replyView(r, liked.has(r.id))), nextCursor: rows.length > take ? items[items.length - 1].id : null };
  }

  private async repliesLikedSet(userId: string, replyIds: string[]) {
    if (replyIds.length === 0) return new Set<string>();
    const rows = await this.prisma.replyLike.findMany({ where: { userId, replyId: { in: replyIds } }, select: { replyId: true } });
    return new Set(rows.map((r) => r.replyId));
  }

  /** Idempotente y a prueba de dobles toques: el contador solo sube si el like se creó de verdad. */
  async likeReply(userId: string, replyId: string) {
    const reply = await this.visibleReply(userId, replyId);
    const { likes, created } = await this.prisma.$transaction(async (tx) => {
      const made = await tx.replyLike.createMany({ data: [{ userId, replyId }], skipDuplicates: true });
      const r = made.count === 1
        ? await tx.reply.update({ where: { id: replyId }, data: { likeCount: { increment: 1 } }, select: { likeCount: true } })
        : await tx.reply.findUniqueOrThrow({ where: { id: replyId }, select: { likeCount: true } });
      return { likes: r.likeCount, created: made.count === 1 };
    });
    if (created) await this.notifications.notify({ userId: reply.authorId, actorId: userId, type: 'REPLY_LIKE', postId: reply.postId, replyId });
    return { liked: true, likes };
  }

  async unlikeReply(userId: string, replyId: string) {
    await this.visibleReply(userId, replyId);
    const likes = await this.prisma.$transaction(async (tx) => {
      const removed = await tx.replyLike.deleteMany({ where: { userId, replyId } });
      if (removed.count === 1) {
        const r = await tx.reply.update({ where: { id: replyId }, data: { likeCount: { decrement: 1 } }, select: { likeCount: true } });
        return r.likeCount;
      }
      return (await tx.reply.findUniqueOrThrow({ where: { id: replyId }, select: { likeCount: true } })).likeCount;
    });
    return { liked: false, likes };
  }

  /** Borra la autora de la respuesta o el autor de la publicación (moderar su hilo). Borrado lógico. */
  async deleteReply(userId: string, replyId: string) {
    const reply = await this.prisma.reply.findFirst({ where: { id: replyId, deletedAt: null }, include: { post: true } });
    if (!reply) throw new NotFoundException('Respuesta no encontrada');
    if (reply.authorId !== userId && reply.post.authorId !== userId) throw new ForbiddenException('No puedes borrar esta respuesta');
    await this.removeReply(reply);
  }

  /** Borrado lógico de una respuesta y su subárbol con los contadores al día (también lo usa moderación). */
  async removeReply(reply: { id: string; postId: string; parentId: string | null }) {
    const replyId = reply.id;
    await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const res = await tx.reply.updateMany({ where: { id: replyId, deletedAt: null }, data: { deletedAt: now } });
      if (res.count !== 1) return;
      // Borrar una respuesta se lleva todo lo que cuelga de ella (cualquier nivel).
      const rows = await tx.$queryRaw<{ id: string }[]>`
        WITH RECURSIVE sub AS (
          SELECT id FROM "Reply" WHERE "parentId" = ${replyId} AND "deletedAt" IS NULL
          UNION ALL
          SELECT r.id FROM "Reply" r JOIN sub ON r."parentId" = sub.id WHERE r."deletedAt" IS NULL
        ) SELECT id FROM sub`;
      if (rows.length > 0) await tx.reply.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { deletedAt: now } });
      await tx.post.update({ where: { id: reply.postId }, data: { replyCount: { decrement: 1 + rows.length } } });
      if (reply.parentId) await tx.reply.update({ where: { id: reply.parentId }, data: { childCount: { decrement: 1 } } });
    });
  }

  /**
   * Una respuesta con su contexto (a quién contestaba y de qué publicación es), para abrir un hilo
   * directamente desde un aviso.
   */
  async replyContext(viewerId: string, replyId: string) {
    const reply = await this.visibleReply(viewerId, replyId);
    const [full, parent, post] = await Promise.all([
      this.prisma.reply.findUniqueOrThrow({ where: { id: reply.id }, include: { author: { select: AUTHOR_SELECT } } }),
      reply.parentId
        ? this.prisma.reply.findFirst({
            where: { id: reply.parentId, deletedAt: null, author: { deletedAt: null, NOT: { OR: [{ blocksMade: { some: { blockedId: viewerId } } }, { blockedBy: { some: { blockerId: viewerId } } }] } } },
            include: { author: { select: AUTHOR_SELECT } },
          })
        : null,
      this.prisma.post.findUniqueOrThrow({ where: { id: reply.postId }, select: { id: true, title: true, authorId: true } }),
    ]);
    const liked = await this.repliesLikedSet(viewerId, [full.id, ...(parent ? [parent.id] : [])]);
    return {
      reply: this.replyView(full, liked.has(full.id)),
      parent: parent ? this.replyView(parent, liked.has(parent.id)) : null,
      post,
    };
  }

  /** URL firmada de corta vida para oír una respuesta; exige poder ver la publicación y a la autora. */
  async playReply(viewerId: string, replyId: string) {
    const reply = await this.prisma.reply.findFirst({
      where: {
        id: replyId, deletedAt: null,
        author: {
          deletedAt: null,
          NOT: { OR: [{ blocksMade: { some: { blockedId: viewerId } } }, { blockedBy: { some: { blockerId: viewerId } } }] },
        },
        post: PostsService.visibleWhere(viewerId),
      },
    });
    if (!reply) throw new NotFoundException('Respuesta no encontrada');
    return {
      durationMs: reply.durationMs,
      url: await this.storage.presignGet(reply.audioKey, REPLY_URL_TTL_S),
      expiresInSeconds: REPLY_URL_TTL_S,
    };
  }

  private replyView(
    r: { id: string; postId: string; parentId: string | null; depth: number; durationMs: number; waveform: unknown; createdAt: Date; likeCount: number; childCount: number; author: { id: string; username: string; displayName: string | null } },
    liked: boolean,
  ) {
    return {
      id: r.id, postId: r.postId, parentId: r.parentId, depth: r.depth, author: r.author, durationMs: r.durationMs, waveform: r.waveform, createdAt: r.createdAt,
      counts: { likes: r.likeCount, replies: r.childCount }, viewer: { liked },
    };
  }
}

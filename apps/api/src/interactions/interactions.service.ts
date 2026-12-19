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
const clampLimit = (n?: number) => Math.min(Math.max(Number(n) || 20, 1), 50);

@Injectable()
export class InteractionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posts: PostsService,
    private readonly storage: StorageService,
    private readonly notifications: NotificationsService,
  ) {}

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
      items: items.map((r) => ({ ...this.posts.view(r.post), viewer: { liked: true } })),
      nextCursor: rows.length > take ? items[items.length - 1].postId : null,
    };
  }

  /** Cuáles de estas publicaciones me gustan (para marcar el corazón en listas). */
  async likedSet(userId: string | undefined, postIds: string[]): Promise<Set<string>> {
    if (!userId || postIds.length === 0) return new Set();
    const rows = await this.prisma.like.findMany({ where: { userId, postId: { in: postIds } }, select: { postId: true } });
    return new Set(rows.map((r) => r.postId));
  }

  // ───────────────────────── respuestas de voz ─────────────────────────

  async createReply(authorId: string, postId: string, assetId: string) {
    const post = await this.visiblePost(authorId, postId);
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
      const reply = await this.prisma.$transaction(async (tx) => {
        const r = await tx.reply.create({
          data: {
            postId: post.id, authorId, assetId: asset.id, audioKey: asset.key!, durationMs: asset.durationMs!,
            waveform: asset.waveform ?? undefined,
          },
          include: { author: { select: AUTHOR_SELECT } },
        });
        await tx.post.update({ where: { id: post.id }, data: { replyCount: { increment: 1 } } });
        return r;
      });
      await this.notifications.notify({ userId: post.authorId, actorId: authorId, type: 'REPLY', postId: post.id, replyId: reply.id });
      return this.replyView(reply);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Ese audio ya es una respuesta');
      throw e;
    }
  }

  /** Respuestas visibles: sin borradas, sin cuentas eliminadas y sin personas bloqueadas en ninguno de los dos sentidos. */
  async listReplies(viewerId: string, postId: string, cursor?: string, limit?: number) {
    await this.visiblePost(viewerId, postId);
    const take = clampLimit(limit);
    const rows = await this.prisma.reply.findMany({
      where: {
        postId, deletedAt: null,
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
    return { items: items.map((r) => this.replyView(r)), nextCursor: rows.length > take ? items[items.length - 1].id : null };
  }

  /** Borra la autora de la respuesta o el autor de la publicación (moderar su hilo). Borrado lógico. */
  async deleteReply(userId: string, replyId: string) {
    const reply = await this.prisma.reply.findFirst({ where: { id: replyId, deletedAt: null }, include: { post: true } });
    if (!reply) throw new NotFoundException('Respuesta no encontrada');
    if (reply.authorId !== userId && reply.post.authorId !== userId) throw new ForbiddenException('No puedes borrar esta respuesta');
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.reply.updateMany({ where: { id: replyId, deletedAt: null }, data: { deletedAt: new Date() } });
      if (res.count === 1) {
        await tx.post.update({ where: { id: reply.postId }, data: { replyCount: { decrement: 1 } } });
      }
    });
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

  private replyView(r: { id: string; postId: string; durationMs: number; waveform: unknown; createdAt: Date; author: { id: string; username: string; displayName: string | null } }) {
    return { id: r.id, postId: r.postId, author: r.author, durationMs: r.durationMs, waveform: r.waveform, createdAt: r.createdAt };
  }
}

import {
  BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, NotFoundException,
} from '@nestjs/common';
import { FollowStatus, Prisma, ProcessingStatus } from '@prisma/client';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { postVisibleWhere } from './visibility';
import { CreatePostDto, UpdatePostDto } from './dto/posts.dto';
import { CATEGORIES, MAX_POSTS_PER_DAY, collectHashtags, collectMentions, normalizeTag } from './posts.util';

const AUTHOR_SELECT = { id: true, username: true, displayName: true } satisfies Prisma.UserSelect;
const clampLimit = (n?: number) => Math.min(Math.max(Number(n) || 20, 1), 50);

type PostWithAuthor = Prisma.PostGetPayload<{ include: { author: { select: typeof AUTHOR_SELECT } } }>;

@Injectable()
export class PostsService {
  constructor(private readonly prisma: PrismaService, private readonly notifications: NotificationsService) {}

  /**
   * De estas publicaciones, en cuáles puede responder `viewerId`: la autora siempre; si no, según `replyPolicy`
   * (todos, solo quien la sigue con seguimiento aceptado, o nadie).
   */
  async canReplyIds(viewerId: string | undefined, posts: { id: string; authorId: string; replyPolicy: string }[]): Promise<Set<string>> {
    if (!viewerId) return new Set();
    const needFollow = posts.filter((p) => p.replyPolicy === 'FOLLOWERS' && p.authorId !== viewerId);
    const follows = needFollow.length
      ? new Set((await this.prisma.follow.findMany({
        where: { followerId: viewerId, status: FollowStatus.ACCEPTED, followingId: { in: needFollow.map((p) => p.authorId) } }, select: { followingId: true },
      })).map((f) => f.followingId))
      : new Set<string>();
    return new Set(posts.filter((p) => p.authorId === viewerId || p.replyPolicy === 'EVERYONE' || (p.replyPolicy === 'FOLLOWERS' && follows.has(p.authorId))).map((p) => p.id));
  }

  /** Avisa (una vez) a quienes se mencionan con @ y pueden ver la publicación. Nunca rompe lo que publica. */
  private async notifyMentions(post: { id: string; authorId: string }, usernames: string[]) {
    if (usernames.length === 0) return;
    const users = await this.prisma.user.findMany({ where: { username: { in: usernames }, deletedAt: null }, select: { id: true } });
    for (const u of users) {
      if (u.id === post.authorId) continue;
      const visible = await this.prisma.post.count({ where: { AND: [{ id: post.id }, PostsService.visibleWhere(u.id)] } });
      if (visible > 0) await this.notifications.notify({ userId: u.id, actorId: post.authorId, type: 'MENTION', postId: post.id });
    }
  }

  /** Usernames de `collectMentions` que existen de verdad (los demás @ son solo texto). */
  private async existingUsernames(candidates: string[]): Promise<string[]> {
    if (candidates.length === 0) return [];
    const rows = await this.prisma.user.findMany({ where: { username: { in: candidates }, deletedAt: null }, select: { username: true } });
    const ok = new Set(rows.map((r) => r.username));
    return candidates.filter((c) => ok.has(c));
  }

  /** Ver `postVisibleWhere` (vive aparte para que otros módulos la usen sin importar este servicio). */
  static visibleWhere(viewerId?: string): Prisma.PostWhereInput {
    return postVisibleWhere(viewerId);
  }

  async create(authorId: string, dto: CreatePostDto) {
    const asset = await this.prisma.audioAsset.findUnique({ where: { id: dto.assetId } });
    if (!asset || asset.ownerId !== authorId || asset.purpose !== 'POST') {
      throw new BadRequestException('Audio no válido');
    }
    if (asset.status !== ProcessingStatus.READY || !asset.key) {
      throw new BadRequestException('El audio aún no está procesado');
    }
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const today = await this.prisma.post.count({ where: { authorId, createdAt: { gte: startOfDay } } });
    if (today >= MAX_POSTS_PER_DAY) {
      throw new HttpException(`Límite de ${MAX_POSTS_PER_DAY} publicaciones por día`, HttpStatus.TOO_MANY_REQUESTS);
    }
    try {
      const post = await this.prisma.post.create({
        data: {
          authorId,
          assetId: asset.id,
          audioKey: asset.key,
          durationMs: asset.durationMs,
          segmentsMs: asset.segmentsMs,
          waveform: asset.waveform ?? undefined,
          status: ProcessingStatus.READY,
          title: dto.title,
          description: dto.description,
          category: dto.category,
          hashtags: collectHashtags(dto.hashtags, dto.description),
          audience: dto.audience,
          listenMode: dto.listenMode,
          replyPolicy: dto.replyPolicy,
          mentions: await this.existingUsernames(collectMentions(dto.description)),
        },
        include: { author: { select: AUTHOR_SELECT } },
      });
      await this.notifyMentions(post, post.mentions);
      return this.view(post);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('Ese audio ya está publicado');
      }
      throw e;
    }
  }

  async get(viewerId: string | undefined, id: string) {
    const post = await this.prisma.post.findFirst({
      where: { AND: [{ id }, PostsService.visibleWhere(viewerId)] },
      include: { author: { select: AUTHOR_SELECT } },
    });
    if (!post) throw new NotFoundException('Publicación no encontrada');
    if (!viewerId) return this.view(post);
    const [liked, saved, canReply] = await Promise.all([
      this.prisma.like.findUnique({ where: { userId_postId: { userId: viewerId, postId: id } } }),
      this.prisma.savedPost.findUnique({ where: { userId_postId: { userId: viewerId, postId: id } } }),
      this.canReplyIds(viewerId, [post]),
    ]);
    return { ...this.view(post), viewer: { liked: !!liked, saved: !!saved, canReply: canReply.has(id) } };
  }

  async update(authorId: string, id: string, dto: UpdatePostDto) {
    const post = await this.ownPost(authorId, id);
    const data: Prisma.PostUpdateInput = {
      title: dto.title, description: dto.description, category: dto.category, audience: dto.audience, replyPolicy: dto.replyPolicy,
    };
    let fresh: string[] = [];
    if (dto.description !== undefined) {
      data.mentions = await this.existingUsernames(collectMentions(dto.description));
      fresh = (data.mentions as string[]).filter((m) => !post.mentions.includes(m)); // solo se avisa de las nuevas
    }
    if (dto.hashtags !== undefined || dto.description !== undefined) {
      data.hashtags = collectHashtags(dto.hashtags ?? post.hashtags, dto.description ?? post.description);
    }
    const updated = await this.prisma.post.update({
      where: { id }, data, include: { author: { select: AUTHOR_SELECT } },
    });
    await this.notifyMentions(updated, fresh);
    return this.view(updated);
  }

  async remove(authorId: string, id: string) {
    await this.ownPost(authorId, id);
    await this.prisma.post.update({ where: { id }, data: { deletedAt: new Date(), pinned: false } });
  }

  /** Una sola publicación fijada por perfil. */
  async pin(authorId: string, id: string) {
    await this.ownPost(authorId, id);
    await this.prisma.$transaction([
      this.prisma.post.updateMany({ where: { authorId, pinned: true }, data: { pinned: false } }),
      this.prisma.post.update({ where: { id }, data: { pinned: true } }),
    ]);
  }

  async unpin(authorId: string, id: string) {
    await this.ownPost(authorId, id);
    await this.prisma.post.update({ where: { id }, data: { pinned: false } });
  }

  async listByUser(viewerId: string | undefined, username: string, cursor?: string, limit?: number) {
    const user = await this.prisma.user.findFirst({
      where: { username: username.toLowerCase(), deletedAt: null }, select: { id: true },
    });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    return this.page(
      { AND: [{ authorId: user.id }, PostsService.visibleWhere(viewerId)] },
      [{ pinned: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      cursor, limit,
    );
  }

  async listByHashtag(viewerId: string | undefined, tag: string, cursor?: string, limit?: number) {
    const t = normalizeTag(tag);
    if (!t) throw new BadRequestException('Hashtag no válido');
    return this.page(
      { AND: [{ hashtags: { has: t } }, PostsService.visibleWhere(viewerId)] },
      [{ createdAt: 'desc' }, { id: 'desc' }],
      cursor, limit,
    );
  }

  categories() {
    return CATEGORIES;
  }

  private async page(where: Prisma.PostWhereInput, orderBy: Prisma.PostOrderByWithRelationInput[], cursor?: string, limit?: number) {
    const take = clampLimit(limit);
    const rows = await this.prisma.post.findMany({
      where, orderBy, take: take + 1,
      include: { author: { select: AUTHOR_SELECT } },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const items = rows.slice(0, take);
    return {
      items: items.map((p) => this.view(p)),
      nextCursor: rows.length > take ? items[items.length - 1].id : null,
    };
  }

  private async ownPost(authorId: string, id: string) {
    const post = await this.prisma.post.findFirst({ where: { id, authorId, deletedAt: null } });
    if (!post) throw new NotFoundException('Publicación no encontrada');
    return post;
  }

  /** Vista pública: nunca incluye audioKey ni assetId (el audio se entrega con credenciales temporales, F06). */
  view(p: PostWithAuthor) {
    return {
      id: p.id,
      author: p.author,
      title: p.title,
      description: p.description,
      category: p.category,
      hashtags: p.hashtags,
      audience: p.audience,
      listenMode: p.listenMode,
      replyPolicy: p.replyPolicy,
      mentions: p.mentions,
      durationMs: p.durationMs,
      waveform: p.waveform,
      pinned: p.pinned,
      createdAt: p.createdAt,
      counts: { plays: p.playCount, likes: p.likeCount, replies: p.replyCount },
      shareUrl: `${process.env.APP_URL ?? 'https://voist.app'}/p/${p.id}`,
    };
  }
}

import {
  BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, NotFoundException,
} from '@nestjs/common';
import { FollowStatus, Prisma, ProcessingStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreatePostDto, UpdatePostDto } from './dto/posts.dto';
import { CATEGORIES, MAX_POSTS_PER_DAY, collectHashtags, normalizeTag } from './posts.util';

const AUTHOR_SELECT = { id: true, username: true, displayName: true } satisfies Prisma.UserSelect;
const clampLimit = (n?: number) => Math.min(Math.max(Number(n) || 20, 1), 50);

type PostWithAuthor = Prisma.PostGetPayload<{ include: { author: { select: typeof AUTHOR_SELECT } } }>;

@Injectable()
export class PostsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Regla única de visibilidad (también la usará el feed, F07). Un anónimo solo ve contenido público
   * de cuentas públicas; los bloqueos excluyen en ambos sentidos; una cuenta privada solo muestra
   * sus publicaciones, incluso las "públicas", a seguidores aceptados.
   */
  static visibleWhere(viewerId?: string): Prisma.PostWhereInput {
    const base: Prisma.PostWhereInput = { deletedAt: null, status: ProcessingStatus.READY, author: { deletedAt: null } };
    if (!viewerId) {
      return { ...base, audience: 'PUBLIC', author: { deletedAt: null, isPrivate: false } };
    }
    const follows = { followers: { some: { followerId: viewerId, status: FollowStatus.ACCEPTED } } };
    return {
      AND: [
        base,
        {
          author: {
            NOT: { OR: [{ blocksMade: { some: { blockedId: viewerId } } }, { blockedBy: { some: { blockerId: viewerId } } }] },
          },
        },
        {
          OR: [
            { authorId: viewerId },
            { audience: 'PUBLIC', author: { OR: [{ isPrivate: false }, follows] } },
            { audience: 'FOLLOWERS', author: follows },
            { audience: 'CLOSE_CIRCLE', author: { closeCircle: { some: { friendId: viewerId } } } },
          ],
        },
      ],
    };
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
        },
        include: { author: { select: AUTHOR_SELECT } },
      });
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
    const liked = await this.prisma.like.findUnique({ where: { userId_postId: { userId: viewerId, postId: id } } });
    return { ...this.view(post), viewer: { liked: !!liked } };
  }

  async update(authorId: string, id: string, dto: UpdatePostDto) {
    const post = await this.ownPost(authorId, id);
    const data: Prisma.PostUpdateInput = {
      title: dto.title, description: dto.description, category: dto.category, audience: dto.audience,
    };
    if (dto.hashtags !== undefined || dto.description !== undefined) {
      data.hashtags = collectHashtags(dto.hashtags ?? post.hashtags, dto.description ?? post.description);
    }
    const updated = await this.prisma.post.update({
      where: { id }, data, include: { author: { select: AUTHOR_SELECT } },
    });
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
      durationMs: p.durationMs,
      waveform: p.waveform,
      pinned: p.pinned,
      createdAt: p.createdAt,
      counts: { plays: p.playCount, likes: p.likeCount, replies: p.replyCount },
      shareUrl: `${process.env.APP_URL ?? 'https://voist.app'}/p/${p.id}`,
    };
  }
}

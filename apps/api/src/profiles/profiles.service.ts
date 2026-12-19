import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import { FollowStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { StorageService } from '../audio/storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { AVATAR_MAX_BYTES, AVATAR_TYPES, PROFILE_MEDIA_TTL_S, sniffImage } from './avatar';
import { UpdateProfileDto } from './dto/profiles.dto';

// Nunca se devuelven claves de almacenamiento al cliente: solo si existe avatar o bio de voz.
const PUBLIC_SELECT = {
  id: true, username: true, displayName: true, bio: true, isPrivate: true,
} satisfies Prisma.UserSelect;
const PROFILE_SELECT = { ...PUBLIC_SELECT, avatarKey: true, voiceBioKey: true } satisfies Prisma.UserSelect;

const clampLimit = (n?: number) => Math.min(Math.max(n ?? 20, 1), 50);

@Injectable()
export class ProfilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly notifications: NotificationsService,
  ) {}

  private async findByUsername(username: string) {
    const user = await this.prisma.user.findFirst({
      where: { username: username.toLowerCase(), deletedAt: null },
      select: PROFILE_SELECT,
    });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    return user;
  }

  private async isBlockedEitherWay(a: string, b: string) {
    const n = await this.prisma.block.count({
      where: { OR: [{ blockerId: a, blockedId: b }, { blockerId: b, blockedId: a }] },
    });
    return n > 0;
  }

  /** Un usuario bloqueado (en cualquier sentido) ve el perfil como inexistente. */
  private async findVisible(viewerId: string | undefined, username: string) {
    const user = await this.findByUsername(username);
    if (viewerId && viewerId !== user.id && (await this.isBlockedEitherWay(viewerId, user.id))) {
      throw new NotFoundException('Usuario no encontrado');
    }
    return user;
  }

  async getProfile(viewerId: string | undefined, username: string) {
    const { avatarKey, voiceBioKey, ...user } = await this.findVisible(viewerId, username);
    const [followers, following, rel] = await Promise.all([
      this.prisma.follow.count({ where: { followingId: user.id, status: FollowStatus.ACCEPTED } }),
      this.prisma.follow.count({ where: { followerId: user.id, status: FollowStatus.ACCEPTED } }),
      viewerId && viewerId !== user.id
        ? this.prisma.follow.findUnique({
            where: { followerId_followingId: { followerId: viewerId, followingId: user.id } },
          })
        : null,
    ]);
    // Medios del perfil: URL firmadas de corta vida; nunca la clave de almacenamiento.
    const voiceAsset = voiceBioKey
      ? await this.prisma.audioAsset.findFirst({ where: { ownerId: user.id, key: voiceBioKey }, select: { durationMs: true, waveform: true } })
      : null;
    return {
      ...user,
      hasAvatar: !!avatarKey,
      avatarUrl: avatarKey ? await this.storage.presignGet(avatarKey, PROFILE_MEDIA_TTL_S) : null,
      hasVoiceBio: !!voiceBioKey,
      voiceBio: voiceBioKey
        ? {
            url: await this.storage.presignGet(voiceBioKey, PROFILE_MEDIA_TTL_S),
            durationMs: voiceAsset?.durationMs ?? null,
            waveform: voiceAsset?.waveform ?? [],
          }
        : null,
      followersCount: followers,
      followingCount: following,
      relationship: rel ? rel.status : 'NONE',
      isSelf: viewerId === user.id,
      shareUrl: `${process.env.APP_URL ?? 'https://voist.app'}/u/${user.username}`,
    };
  }

  /** Foto de perfil: URL firmada de un solo objeto (tipo y tamaño exactos), como en los audios. */
  async createAvatarUpload(userId: string, contentType: string, sizeBytes: number) {
    const ext = AVATAR_TYPES[contentType];
    if (!ext) throw new BadRequestException('Formato no admitido (JPEG, PNG o WebP)');
    if (!Number.isInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > AVATAR_MAX_BYTES) {
      throw new BadRequestException('La foto no puede pasar de 2 MB');
    }
    const key = `avatars/${userId}/${randomUUID()}.${ext}`;
    return {
      key,
      uploadUrl: await this.storage.presignPut(key, contentType, sizeBytes),
      headers: { 'Content-Type': contentType },
      maxBytes: AVATAR_MAX_BYTES,
    };
  }

  /** Comprueba el objeto subido (existe, tamaño, bytes de imagen reales) y lo deja como foto de perfil. */
  async completeAvatar(userId: string, key: string) {
    // Solo claves emitidas por createAvatarUpload para este usuario: no se puede apuntar a archivos ajenos.
    const ok = new RegExp(`^avatars/${userId}/[0-9a-f-]{36}\\.(jpg|png|webp)$`).test(key);
    if (!ok) throw new BadRequestException('Foto no válida');
    const size = await this.storage.size(key);
    if (size === null) throw new BadRequestException('La foto aún no está subida');
    if (size > AVATAR_MAX_BYTES) {
      await this.storage.remove(key);
      throw new BadRequestException('La foto no puede pasar de 2 MB');
    }
    const kind = sniffImage(await this.storage.getBuffer(key));
    const declared = Object.entries(AVATAR_TYPES).find(([, e]) => key.endsWith(`.${e}`))?.[0];
    if (!kind || kind !== declared) {
      await this.storage.remove(key);
      throw new BadRequestException('El archivo no es una imagen válida');
    }
    const prev = await this.prisma.user.findUnique({ where: { id: userId }, select: { avatarKey: true } });
    await this.prisma.user.update({ where: { id: userId }, data: { avatarKey: key } });
    if (prev?.avatarKey && prev.avatarKey !== key) await this.storage.remove(prev.avatarKey);
    return { hasAvatar: true, avatarUrl: await this.storage.presignGet(key, PROFILE_MEDIA_TTL_S) };
  }

  async removeAvatar(userId: string) {
    const prev = await this.prisma.user.findUnique({ where: { id: userId }, select: { avatarKey: true } });
    await this.prisma.user.update({ where: { id: userId }, data: { avatarKey: null } });
    if (prev?.avatarKey) await this.storage.remove(prev.avatarKey);
  }

  async updateMe(userId: string, dto: UpdateProfileDto) {
    if (dto.username) {
      const taken = await this.prisma.user.findFirst({
        where: { username: dto.username, NOT: { id: userId } },
        select: { id: true },
      });
      if (taken) throw new ConflictException('Nombre de usuario no disponible');
    }
    const { voiceBioAssetId, ...rest } = dto;
    const data: Prisma.UserUpdateInput = { ...rest };
    if (voiceBioAssetId !== undefined) {
      if (voiceBioAssetId === null) data.voiceBioKey = null;
      else {
        // Solo un audio propio, ya procesado y creado para bio de voz (evita apuntar al audio de otro usuario).
        const asset = await this.prisma.audioAsset.findUnique({ where: { id: voiceBioAssetId } });
        if (!asset || asset.ownerId !== userId || asset.purpose !== 'VOICE_BIO' || asset.status !== 'READY' || !asset.key) {
          throw new BadRequestException('Audio de bio no válido o aún en procesamiento');
        }
        data.voiceBioKey = asset.key;
      }
    }
    const user = await this.prisma.user.update({ where: { id: userId }, data, select: PUBLIC_SELECT });
    // Al pasar a perfil público, las solicitudes pendientes se aceptan.
    if (dto.isPrivate === false) {
      await this.prisma.follow.updateMany({
        where: { followingId: userId, status: FollowStatus.PENDING },
        data: { status: FollowStatus.ACCEPTED },
      });
    }
    return user;
  }

  async follow(viewerId: string, username: string) {
    const target = await this.findVisible(viewerId, username);
    if (target.id === viewerId) throw new BadRequestException('No puedes seguirte a ti mismo');
    const status = target.isPrivate ? FollowStatus.PENDING : FollowStatus.ACCEPTED;
    const where = { followerId_followingId: { followerId: viewerId, followingId: target.id } };
    const existing = await this.prisma.follow.findUnique({ where });
    if (existing) return { status: existing.status };
    await this.prisma.follow.create({ data: { followerId: viewerId, followingId: target.id, status } });
    await this.notifications.notify({
      userId: target.id, actorId: viewerId, type: status === FollowStatus.PENDING ? 'FOLLOW_REQUEST' : 'FOLLOW',
    });
    return { status };
  }

  async unfollow(viewerId: string, username: string) {
    const target = await this.findByUsername(username);
    await this.prisma.follow.deleteMany({ where: { followerId: viewerId, followingId: target.id } });
  }

  listRequests(userId: string) {
    return this.prisma.follow.findMany({
      where: { followingId: userId, status: FollowStatus.PENDING },
      select: { createdAt: true, follower: { select: PUBLIC_SELECT } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async resolveRequest(userId: string, followerId: string, accept: boolean) {
    const where = { followerId_followingId: { followerId, followingId: userId } };
    const req = await this.prisma.follow.findUnique({ where });
    if (!req || req.status !== FollowStatus.PENDING) throw new NotFoundException('Solicitud no encontrada');
    if (accept) {
      await this.prisma.follow.update({ where, data: { status: FollowStatus.ACCEPTED } });
      await this.notifications.notify({ userId: followerId, actorId: userId, type: 'FOLLOW_ACCEPTED' });
    } else await this.prisma.follow.delete({ where });
  }

  /** Solo el dueño o sus seguidores aceptados ven las listas de un perfil privado. */
  private async assertCanSeeLists(viewerId: string | undefined, user: { id: string; isPrivate: boolean }) {
    if (!user.isPrivate || viewerId === user.id) return;
    const ok = viewerId
      ? await this.prisma.follow.findUnique({
          where: { followerId_followingId: { followerId: viewerId, followingId: user.id } },
        })
      : null;
    if (ok?.status !== FollowStatus.ACCEPTED) throw new ForbiddenException('Perfil privado');
  }

  async listFollowers(viewerId: string | undefined, username: string, cursor?: string, limit?: number) {
    const user = await this.findVisible(viewerId, username);
    await this.assertCanSeeLists(viewerId, user);
    const take = clampLimit(limit);
    const rows = await this.prisma.follow.findMany({
      where: { followingId: user.id, status: FollowStatus.ACCEPTED },
      select: { followerId: true, follower: { select: PUBLIC_SELECT } },
      orderBy: [{ createdAt: 'desc' }, { followerId: 'asc' }],
      take: take + 1,
      ...(cursor ? { cursor: { followerId_followingId: { followerId: cursor, followingId: user.id } }, skip: 1 } : {}),
    });
    return this.page(rows, take, (r) => r.followerId, (r) => r.follower);
  }

  async listFollowing(viewerId: string | undefined, username: string, cursor?: string, limit?: number) {
    const user = await this.findVisible(viewerId, username);
    await this.assertCanSeeLists(viewerId, user);
    const take = clampLimit(limit);
    const rows = await this.prisma.follow.findMany({
      where: { followerId: user.id, status: FollowStatus.ACCEPTED },
      select: { followingId: true, following: { select: PUBLIC_SELECT } },
      orderBy: [{ createdAt: 'desc' }, { followingId: 'asc' }],
      take: take + 1,
      ...(cursor ? { cursor: { followerId_followingId: { followerId: user.id, followingId: cursor } }, skip: 1 } : {}),
    });
    return this.page(rows, take, (r) => r.followingId, (r) => r.following);
  }

  private page<T, U>(rows: T[], take: number, id: (r: T) => string, map: (r: T) => U) {
    const hasMore = rows.length > take;
    const items = rows.slice(0, take);
    return { items: items.map(map), nextCursor: hasMore ? id(items[items.length - 1]) : null };
  }

  async block(viewerId: string, username: string) {
    const target = await this.findByUsername(username);
    if (target.id === viewerId) throw new BadRequestException('No puedes bloquearte a ti mismo');
    await this.prisma.$transaction([
      this.prisma.block.upsert({
        where: { blockerId_blockedId: { blockerId: viewerId, blockedId: target.id } },
        create: { blockerId: viewerId, blockedId: target.id },
        update: {},
      }),
      this.prisma.follow.deleteMany({
        where: {
          OR: [
            { followerId: viewerId, followingId: target.id },
            { followerId: target.id, followingId: viewerId },
          ],
        },
      }),
    ]);
  }

  async unblock(viewerId: string, username: string) {
    const target = await this.findByUsername(username);
    await this.prisma.block.deleteMany({ where: { blockerId: viewerId, blockedId: target.id } });
  }

  async mute(viewerId: string, username: string) {
    const target = await this.findByUsername(username);
    if (target.id === viewerId) throw new BadRequestException('No puedes silenciarte a ti mismo');
    await this.prisma.mute.upsert({
      where: { muterId_mutedId: { muterId: viewerId, mutedId: target.id } },
      create: { muterId: viewerId, mutedId: target.id },
      update: {},
    });
  }

  async unmute(viewerId: string, username: string) {
    const target = await this.findByUsername(username);
    await this.prisma.mute.deleteMany({ where: { muterId: viewerId, mutedId: target.id } });
  }

  async search(viewerId: string | undefined, q: string, limit?: number) {
    const term = q.trim().replace(/^@/, '');
    if (term.length < 2) return [];
    const blocked = viewerId ? await this.blockedIds(viewerId) : [];
    return this.prisma.user.findMany({
      where: {
        deletedAt: null,
        id: { notIn: blocked },
        OR: [
          { username: { contains: term, mode: 'insensitive' } },
          { displayName: { contains: term, mode: 'insensitive' } },
        ],
      },
      select: PUBLIC_SELECT,
      orderBy: { username: 'asc' },
      take: clampLimit(limit),
    });
  }

  private async blockedIds(userId: string) {
    const rows = await this.prisma.block.findMany({
      where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
      select: { blockerId: true, blockedId: true },
    });
    return rows.map((r) => (r.blockerId === userId ? r.blockedId : r.blockerId));
  }

  /** Amigos de amigos; si no hay suficientes, usuarios recientes (nunca un feed vacío). */
  async suggestions(userId: string, limit?: number) {
    const take = clampLimit(limit);
    const excluded = [userId, ...(await this.blockedIds(userId))];
    const mine = await this.prisma.follow.findMany({
      where: { followerId: userId },
      select: { followingId: true },
    });
    const followed = mine.map((f) => f.followingId);
    const notIn = [...excluded, ...followed];

    const fof = followed.length
      ? await this.prisma.user.findMany({
          where: {
            deletedAt: null,
            id: { notIn },
            followers: { some: { followerId: { in: followed }, status: FollowStatus.ACCEPTED } },
          },
          select: PUBLIC_SELECT,
          take,
        })
      : [];
    if (fof.length >= take) return fof;
    const fill = await this.prisma.user.findMany({
      where: { deletedAt: null, id: { notIn: [...notIn, ...fof.map((u) => u.id)] } },
      select: PUBLIC_SELECT,
      orderBy: { createdAt: 'desc' },
      take: take - fof.length,
    });
    return [...fof, ...fill];
  }
}

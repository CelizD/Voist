import {
  BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException,
} from '@nestjs/common';
import { Prisma, ProcessingStatus } from '@prisma/client';
import { StorageService } from '../audio/storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';

const USER_SELECT = { id: true, username: true, displayName: true } satisfies Prisma.UserSelect;
const MESSAGE_URL_TTL_S = 300;
export const MAX_MESSAGES_PER_DAY = 300;
export const MAX_NEW_CONVERSATIONS_PER_DAY = 20;
const clampLimit = (n?: number) => Math.min(Math.max(Number(n) || 30, 1), 50);

type Conv = { id: string; userAId: string; userBId: string; lastReadAtA: Date | null; lastReadAtB: Date | null };

/** Chats de voz 1 a 1: solo mensajes de audio (propósito MESSAGE, ≤ 300 s). */
@Injectable()
export class ChatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly notifications: NotificationsService,
  ) {}

  private pair(a: string, b: string) {
    return a < b ? { userAId: a, userBId: b } : { userAId: b, userBId: a };
  }

  private other(c: { userAId: string; userBId: string }, me: string) {
    return c.userAId === me ? c.userBId : c.userAId;
  }

  private async isBlocked(a: string, b: string) {
    const n = await this.prisma.block.count({
      where: { OR: [{ blockerId: a, blockedId: b }, { blockerId: b, blockedId: a }] },
    });
    return n > 0;
  }

  /** Conversación de la que esta persona forma parte y cuya otra parte sigue activa; 404 si no. */
  private async mine(userId: string, id: string): Promise<Conv> {
    const c = await this.prisma.conversation.findFirst({
      where: { id, OR: [{ userAId: userId }, { userBId: userId }] },
    });
    if (!c) throw new NotFoundException('Conversación no encontrada');
    const other = await this.prisma.user.findFirst({ where: { id: this.other(c, userId), deletedAt: null }, select: { id: true } });
    if (!other) throw new NotFoundException('Conversación no encontrada');
    return c;
  }

  /** Abre (o devuelve) la conversación con otra persona. */
  async open(userId: string, username: string) {
    const target = await this.prisma.user.findFirst({
      where: { username: username.toLowerCase(), deletedAt: null }, select: USER_SELECT,
    });
    if (!target) throw new NotFoundException('Usuario no encontrado');
    if (target.id === userId) throw new BadRequestException('No puedes escribirte a ti mismo');
    // Bloqueo en cualquier sentido: se responde como si la persona no existiera.
    if (await this.isBlocked(userId, target.id)) throw new NotFoundException('Usuario no encontrado');
    const pair = this.pair(userId, target.id);
    let conv = await this.prisma.conversation.findUnique({ where: { userAId_userBId: pair } });
    if (!conv) {
      const startOfDay = new Date();
      startOfDay.setUTCHours(0, 0, 0, 0);
      const today = await this.prisma.conversation.count({
        where: { createdAt: { gte: startOfDay }, OR: [{ userAId: userId }, { userBId: userId }] },
      });
      if (today >= MAX_NEW_CONVERSATIONS_PER_DAY) {
        throw new HttpException(`Límite de ${MAX_NEW_CONVERSATIONS_PER_DAY} conversaciones nuevas por día`, HttpStatus.TOO_MANY_REQUESTS);
      }
      conv = await this.prisma.conversation.upsert({ where: { userAId_userBId: pair }, create: pair, update: {} });
    }
    return { id: conv.id, with: target };
  }

  private unreadWhere(c: Conv, me: string): Prisma.MessageWhereInput {
    const lastRead = c.userAId === me ? c.lastReadAtA : c.lastReadAtB;
    return {
      conversationId: c.id, deletedAt: null, senderId: { not: me },
      ...(lastRead ? { createdAt: { gt: lastRead } } : {}),
    };
  }

  /** Mis conversaciones con mensajes, las más recientes primero, con el último mensaje y lo no leído. */
  async list(userId: string, cursor?: string, limit?: number) {
    const take = clampLimit(limit);
    const rows = await this.prisma.conversation.findMany({
      where: {
        lastMessageAt: { not: null },
        OR: [{ userAId: userId }, { userBId: userId }],
        // Sin cuentas eliminadas ni personas bloqueadas en ningún sentido.
        userA: { is: { OR: [{ id: userId }, { deletedAt: null, blocksMade: { none: { blockedId: userId } }, blockedBy: { none: { blockerId: userId } } }] } },
        userB: { is: { OR: [{ id: userId }, { deletedAt: null, blocksMade: { none: { blockedId: userId } }, blockedBy: { none: { blockerId: userId } } }] } },
      },
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }], take: take + 1,
      include: { userA: { select: USER_SELECT }, userB: { select: USER_SELECT } },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, take);
    const items = await Promise.all(page.map(async (c) => {
      const [last, unread] = await Promise.all([
        this.prisma.message.findFirst({
          where: { conversationId: c.id, deletedAt: null }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { id: true, senderId: true, durationMs: true, createdAt: true },
        }),
        this.prisma.message.count({ where: this.unreadWhere(c, userId) }),
      ]);
      return {
        id: c.id, with: c.userAId === userId ? c.userB : c.userA, unread,
        lastMessage: last ? { id: last.id, mine: last.senderId === userId, durationMs: last.durationMs, createdAt: last.createdAt } : null,
        lastMessageAt: c.lastMessageAt,
      };
    }));
    return { items, nextCursor: rows.length > take ? page[page.length - 1].id : null };
  }

  /** Total de mensajes sin oír, para la insignia de la pestaña. */
  async unreadCount(userId: string) {
    const convs = await this.prisma.conversation.findMany({
      where: {
        lastMessageAt: { not: null },
        OR: [{ userAId: userId }, { userBId: userId }],
      },
    });
    const visible = [];
    for (const c of convs) {
      const o = this.other(c, userId);
      const ok = await this.prisma.user.count({
        where: { id: o, deletedAt: null, blocksMade: { none: { blockedId: userId } }, blockedBy: { none: { blockerId: userId } } },
      });
      if (ok) visible.push(c);
    }
    const counts = await Promise.all(visible.map((c) => this.prisma.message.count({ where: this.unreadWhere(c, userId) })));
    return { count: counts.reduce((a, b) => a + b, 0) };
  }

  /** Mensajes, los más nuevos primero (la app los invierte); el cursor trae los anteriores. */
  async messages(userId: string, conversationId: string, cursor?: string, limit?: number) {
    const c = await this.mine(userId, conversationId);
    if (await this.isBlocked(userId, this.other(c, userId))) throw new NotFoundException('Conversación no encontrada');
    const take = clampLimit(limit);
    const rows = await this.prisma.message.findMany({
      where: { conversationId, deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const items = rows.slice(0, take).map((m) => this.view(m, userId));
    return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
  }

  async send(userId: string, conversationId: string, assetId: string) {
    const c = await this.mine(userId, conversationId);
    const otherId = this.other(c, userId);
    if (await this.isBlocked(userId, otherId)) throw new ForbiddenException('No puedes enviar mensajes a esta persona');
    const asset = await this.prisma.audioAsset.findUnique({ where: { id: assetId } });
    if (!asset || asset.ownerId !== userId || asset.purpose !== 'MESSAGE') throw new BadRequestException('Audio no válido');
    if (asset.status !== ProcessingStatus.READY || !asset.key || !asset.durationMs) {
      throw new BadRequestException('El audio aún no está procesado');
    }
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const today = await this.prisma.message.count({ where: { senderId: userId, createdAt: { gte: startOfDay } } });
    if (today >= MAX_MESSAGES_PER_DAY) {
      throw new HttpException(`Límite de ${MAX_MESSAGES_PER_DAY} mensajes por día`, HttpStatus.TOO_MANY_REQUESTS);
    }
    try {
      const msg = await this.prisma.$transaction(async (tx) => {
        const m = await tx.message.create({
          data: {
            conversationId, senderId: userId, assetId: asset.id, audioKey: asset.key!, durationMs: asset.durationMs!,
            waveform: asset.waveform ?? undefined,
          },
        });
        // Quien envía ya "leyó" hasta aquí.
        await tx.conversation.update({
          where: { id: conversationId },
          data: { lastMessageAt: m.createdAt, ...(c.userAId === userId ? { lastReadAtA: m.createdAt } : { lastReadAtB: m.createdAt }) },
        });
        return m;
      });
      await this.notifications.pushMessage(otherId, userId, conversationId);
      return this.view(msg, userId);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new BadRequestException('Ese audio ya se envió');
      }
      throw e;
    }
  }

  /** Marca la conversación como oída hasta ahora. Idempotente. */
  async markRead(userId: string, conversationId: string) {
    const c = await this.mine(userId, conversationId);
    await this.prisma.conversation.update({
      where: { id: conversationId },
      data: c.userAId === userId ? { lastReadAtA: new Date() } : { lastReadAtB: new Date() },
    });
  }

  /** Solo quien lo envió puede borrarlo (borrado lógico). */
  async remove(userId: string, messageId: string) {
    const m = await this.prisma.message.findFirst({ where: { id: messageId, deletedAt: null } });
    if (!m) throw new NotFoundException('Mensaje no encontrado');
    if (m.senderId !== userId) throw new ForbiddenException('Solo puedes borrar tus mensajes');
    await this.prisma.message.updateMany({ where: { id: messageId, deletedAt: null }, data: { deletedAt: new Date() } });
  }

  /** URL firmada de corta vida; solo las dos personas de la conversación y mientras no haya bloqueo. */
  async play(userId: string, messageId: string) {
    const m = await this.prisma.message.findFirst({ where: { id: messageId, deletedAt: null }, include: { conversation: true } });
    if (!m) throw new NotFoundException('Mensaje no encontrado');
    const c = await this.mine(userId, m.conversationId).catch(() => null);
    if (!c || (await this.isBlocked(userId, this.other(c, userId)))) throw new NotFoundException('Mensaje no encontrado');
    return {
      durationMs: m.durationMs,
      url: await this.storage.presignGet(m.audioKey, MESSAGE_URL_TTL_S),
      expiresInSeconds: MESSAGE_URL_TTL_S,
    };
  }

  private view(m: { id: string; conversationId: string; senderId: string; durationMs: number; waveform: unknown; createdAt: Date }, me: string) {
    return { id: m.id, conversationId: m.conversationId, mine: m.senderId === me, durationMs: m.durationMs, waveform: m.waveform, createdAt: m.createdAt };
  }
}

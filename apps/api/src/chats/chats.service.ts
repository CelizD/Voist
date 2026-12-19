import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException,
} from '@nestjs/common';
import { Prisma, ProcessingStatus, RequestStatus } from '@prisma/client';
import { StorageService } from '../audio/storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { isMinor } from '../auth/age';
import { NEW_ACCOUNT_DAYS } from '../posts/posts.util';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from './realtime.service';

const USER_SELECT = { id: true, username: true, displayName: true } satisfies Prisma.UserSelect;
const MESSAGE_URL_TTL_S = 300;
export const MAX_MESSAGES_PER_DAY = 300;
export const MAX_NEW_CONVERSATIONS_PER_DAY = 20;
/** Cuentas recién creadas (F11.04): estafas con voz de un conocido empiezan escribiendo a muchos desconocidos. */
export const MAX_NEW_CONVERSATIONS_PER_DAY_NEW_ACCOUNT = 5;
/** Mensajes que se pueden mandar mientras la solicitud sigue sin aceptar. */
export const MAX_REQUEST_MESSAGES = 3;
const clampLimit = (n?: number) => Math.min(Math.max(Number(n) || 30, 1), 50);

type Conv = {
  id: string; userAId: string; userBId: string; lastReadAtA: Date | null; lastReadAtB: Date | null;
  lastMessageAt: Date | null; requestStatus: RequestStatus; requesterId: string | null;
};

/** Cómo ve esta persona la conversación. `DECLINED` solo lo ve quien la rechazó; quien escribió sigue viendo «enviada». */
export type ChatState = 'ACTIVE' | 'REQUEST_SENT' | 'REQUEST_RECEIVED' | 'REQUEST_DECLINED';
export const chatState = (c: Pick<Conv, 'requestStatus' | 'requesterId'>, me: string): ChatState => {
  if (c.requestStatus === 'NONE') return 'ACTIVE';
  if (c.requesterId === me) return 'REQUEST_SENT';
  return c.requestStatus === 'PENDING' ? 'REQUEST_RECEIVED' : 'REQUEST_DECLINED';
};

/** Chats de voz 1 a 1: solo mensajes de audio (propósito MESSAGE, ≤ 300 s). */
@Injectable()
export class ChatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeService,
  ) {
    // «Grabando…» solo entre quienes pueden verse: miembros, sin bloqueo y sin revelar actividad en solicitudes sin aceptar.
    this.realtime.setRecordingGate(async (userId, conversationId) => {
      const c = await this.prisma.conversation.findFirst({ where: { id: conversationId, OR: [{ userAId: userId }, { userBId: userId }] } });
      if (!c) return null;
      if (c.requestStatus !== 'NONE' && c.requesterId !== userId) return null; // quien recibe una solicitud no avisa de nada
      const other = this.other(c, userId);
      if (await this.isBlocked(userId, other)) return null;
      const alive = await this.prisma.user.count({ where: { id: other, deletedAt: null } });
      return alive ? other : null;
    });
  }

  /** ¿Se puede informar de entrega/escucha al remitente? No mientras la solicitud siga sin aceptar (no debe saber si la oyeron). */
  private reveals(c: { requestStatus: RequestStatus; requesterId: string | null }, senderId: string) {
    return c.requestStatus === 'NONE' || c.requesterId !== senderId;
  }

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
      const since = (await this.prisma.user.findUnique({ where: { id: userId }, select: { createdAt: true } }))?.createdAt;
      const isNew = !!since && Date.now() - since.getTime() < NEW_ACCOUNT_DAYS * 86_400_000;
      const cap = isNew ? MAX_NEW_CONVERSATIONS_PER_DAY_NEW_ACCOUNT : MAX_NEW_CONVERSATIONS_PER_DAY;
      if (today >= cap) {
        throw new HttpException(`Límite de ${cap} conversaciones nuevas por día${isNew ? ' en cuentas nuevas' : ''}`, HttpStatus.TOO_MANY_REQUESTS);
      }
      conv = await this.prisma.conversation.upsert({ where: { userAId_userBId: pair }, create: pair, update: {} });
    }
    return { id: conv.id, with: target, state: chatState(conv, userId) };
  }

  private unreadWhere(c: Conv, me: string): Prisma.MessageWhereInput {
    const lastRead = c.userAId === me ? c.lastReadAtA : c.lastReadAtB;
    return {
      conversationId: c.id, deletedAt: null, senderId: { not: me },
      ...(lastRead ? { createdAt: { gt: lastRead } } : {}),
    };
  }

  /** Mis conversaciones con mensajes (sin las solicitudes que me han hecho), las más recientes primero. */
  async list(userId: string, cursor?: string, limit?: number, archived = false) {
    return this.page(userId, {
      AND: [
        // Una solicitud recibida (pendiente o rechazada) vive en su propia bandeja.
        { NOT: { AND: [{ requestStatus: { in: ['PENDING', 'DECLINED'] } }, { requesterId: { not: userId } }] } },
        // Las archivadas (F09.12) salen de la bandeja y tienen su propia lista.
        archived ? { userStates: { some: { userId, archived: true } } } : { userStates: { none: { userId, archived: true } } },
      ],
    }, cursor, limit);
  }

  /** Solicitudes de mensaje que me han hecho y aún no he aceptado ni rechazado. */
  async requests(userId: string, cursor?: string, limit?: number) {
    return this.page(userId, { requestStatus: 'PENDING', requesterId: { not: userId } }, cursor, limit);
  }

  private async page(userId: string, extra: Prisma.ConversationWhereInput, cursor?: string, limit?: number) {
    const take = clampLimit(limit);
    const rows = await this.prisma.conversation.findMany({
      where: {
        AND: [extra],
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
    const st = await this.states(userId, page.map((c) => c.id));
    const items = await Promise.all(page.map(async (c) => {
      const [last, unread] = await Promise.all([
        this.prisma.message.findFirst({
          where: { conversationId: c.id, deletedAt: null }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { id: true, senderId: true, durationMs: true, createdAt: true },
        }),
        this.prisma.message.count({ where: this.unreadWhere(c, userId) }),
      ]);
      return {
        id: c.id, with: c.userAId === userId ? c.userB : c.userA, unread, state: chatState(c, userId),
        muted: st.get(c.id)?.muted ?? false, archived: st.get(c.id)?.archived ?? false,
        lastMessage: last ? { id: last.id, mine: last.senderId === userId, durationMs: last.durationMs, createdAt: last.createdAt } : null,
        lastMessageAt: c.lastMessageAt,
      };
    }));
    return { items, nextCursor: rows.length > take ? page[page.length - 1].id : null };
  }

  /** Silencio y archivo que esta persona puso a cada conversación. */
  private async states(userId: string, ids: string[]) {
    const rows = ids.length ? await this.prisma.conversationUserState.findMany({ where: { userId, conversationId: { in: ids } } }) : [];
    return new Map(rows.map((r) => [r.conversationId, r]));
  }

  /**
   * Silenciar (sin push ni suma a la insignia) y archivar (fuera de la bandeja) son privados de cada persona.
   * Una conversación archivada vuelve a la bandeja cuando llega un mensaje nuevo, salvo que esté silenciada.
   */
  async setSettings(userId: string, conversationId: string, dto: { muted?: boolean; archived?: boolean }) {
    await this.mine(userId, conversationId);
    const data = { ...(dto.muted !== undefined ? { muted: dto.muted } : {}), ...(dto.archived !== undefined ? { archived: dto.archived } : {}) };
    const s = await this.prisma.conversationUserState.upsert({
      where: { conversationId_userId: { conversationId, userId } }, create: { conversationId, userId, ...data }, update: data,
    });
    this.realtime.emit(userId, { type: 'conversation', conversationId }); // sus otros dispositivos
    return { muted: s.muted, archived: s.archived };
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
    let requests = 0;
    for (const c of convs) {
      const o = this.other(c, userId);
      const ok = await this.prisma.user.count({
        where: { id: o, deletedAt: null, blocksMade: { none: { blockedId: userId } }, blockedBy: { none: { blockerId: userId } } },
      });
      if (!ok) continue;
      // Las solicitudes recibidas no suman a lo no oído: se cuentan aparte.
      if (c.requestStatus !== 'NONE' && c.requesterId !== userId) {
        if (c.requestStatus === 'PENDING') requests++;
        continue;
      }
      visible.push(c);
    }
    // Lo silenciado no suma a la insignia (sigue marcado como no oído dentro de la bandeja).
    const st = await this.states(userId, visible.map((c) => c.id));
    const counts = await Promise.all(visible.filter((c) => !st.get(c.id)?.muted).map((c) => this.prisma.message.count({ where: this.unreadWhere(c, userId) })));
    return { count: counts.reduce((a, b) => a + b, 0), requests };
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
    // Quien abre la conversación ya tiene los mensajes en su dispositivo: quedan «entregados».
    if (this.reveals(c, this.other(c, userId))) {
      const marked = await this.prisma.message.updateMany({ where: { conversationId, senderId: { not: userId }, deliveredAt: null, deletedAt: null }, data: { deliveredAt: new Date() } });
      if (marked.count > 0) this.realtime.emit(this.other(c, userId), { type: 'delivered', conversationId });
    }
    const items = await this.viewMany(rows.slice(0, take), userId);
    return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null, state: chatState(c, userId) };
  }

  /**
   * Envía un mensaje. `clientId` (F09.16) lo genera el dispositivo: si la red falla y reintenta con el mismo,
   * se devuelve el mensaje ya creado en vez de duplicarlo. `replyToId` (F09.09) responde a un mensaje concreto.
   */
  async send(userId: string, conversationId: string, assetId: string, opts: { clientId?: string; replyToId?: string } = {}) {
    const c = await this.mine(userId, conversationId);
    const otherId = this.other(c, userId);
    const again = await this.sentBefore(userId, conversationId, opts.clientId, c);
    if (again) return again;
    if (opts.replyToId) {
      const target = await this.prisma.message.count({ where: { id: opts.replyToId, conversationId, deletedAt: null } });
      if (!target) throw new BadRequestException('El mensaje al que respondes ya no existe');
    }
    if (await this.isBlocked(userId, otherId)) throw new ForbiddenException('No puedes enviar mensajes a esta persona');
    // Solicitudes de mensaje: quien escribe a quien no le sigue queda «pendiente» y con tope hasta que acepten.
    const awaiting = c.requestStatus !== 'NONE' && c.requesterId === userId;
    if (awaiting && c.requestStatus === 'DECLINED') throw new ForbiddenException('No puedes enviar mensajes a esta persona');
    if (awaiting) {
      const sent = await this.prisma.message.count({ where: { conversationId, senderId: userId, deletedAt: null } });
      if (sent >= MAX_REQUEST_MESSAGES) throw new ForbiddenException('Espera a que acepte tu solicitud antes de enviar más mensajes');
    }
    let nextRequest: { requestStatus: RequestStatus; requesterId: string | null } | null = null;
    if (c.requestStatus !== 'NONE' && c.requesterId !== userId) {
      nextRequest = { requestStatus: 'NONE', requesterId: null }; // contestar equivale a aceptar
    } else if (c.requestStatus === 'NONE' && !c.lastMessageAt) {
      const follows = await this.prisma.follow.count({ where: { followerId: otherId, followingId: userId, status: 'ACCEPTED' } });
      if (follows === 0) {
        // Protección de menores (F11.21): una persona adulta no puede iniciar un chat con un menor que no la sigue.
        const [me, them] = await Promise.all([
          this.prisma.user.findUnique({ where: { id: userId }, select: { birthDate: true } }),
          this.prisma.user.findUnique({ where: { id: otherId }, select: { birthDate: true } }),
        ]);
        if (isMinor(them?.birthDate) && !isMinor(me?.birthDate)) throw new ForbiddenException('No puedes enviar mensajes a esta persona');
        nextRequest = { requestStatus: 'PENDING', requesterId: userId };
      }
    }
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
            waveform: asset.waveform ?? undefined, clientId: opts.clientId, replyToId: opts.replyToId,
          },
        });
        // Quien envía ya "leyó" hasta aquí.
        await tx.conversation.update({
          where: { id: conversationId },
          data: { lastMessageAt: m.createdAt, ...(nextRequest ?? {}), ...(c.userAId === userId ? { lastReadAtA: m.createdAt } : { lastReadAtB: m.createdAt }) },
        });
        return m;
      });
      const after = nextRequest ? { ...c, ...nextRequest } : c;
      // Si quien recibe tiene la app abierta, el mensaje llega ya: queda entregado (salvo solicitudes: no se revela).
      let delivered = msg;
      if (this.realtime.isOnline(otherId) && this.reveals(after, userId)) {
        delivered = await this.prisma.message.update({ where: { id: msg.id }, data: { deliveredAt: new Date() } });
      }
      this.realtime.emit(otherId, { type: 'message', conversationId });
      this.realtime.emit(userId, { type: 'message', conversationId }); // otros dispositivos de quien envía
      // Una solicitud no hace sonar el móvil de quien no la ha aceptado (evita el spam); se ve en su bandeja de solicitudes.
      const stillRequest = (nextRequest ?? c).requestStatus !== 'NONE';
      const theirs = (await this.states(otherId, [conversationId])).get(conversationId);
      // Un mensaje nuevo saca la conversación del archivo (salvo que la hayan silenciado) y no suena si está silenciada.
      if (theirs?.archived && !theirs.muted) {
        await this.prisma.conversationUserState.update({ where: { conversationId_userId: { conversationId, userId: otherId } }, data: { archived: false } });
      }
      if (!stillRequest && !theirs?.muted) await this.notifications.pushMessage(otherId, userId, conversationId);
      return { ...(await this.viewMany([delivered], userId))[0], state: chatState(after, userId) };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        // Dos envíos simultáneos con el mismo clientId: gana uno y el otro devuelve ese mismo mensaje.
        const dup = await this.sentBefore(userId, conversationId, opts.clientId, c);
        if (dup) return dup;
        throw new BadRequestException('Ese audio ya se envió');
      }
      throw e;
    }
  }

  /** Acepta la solicitud de mensaje: desde ahora es una conversación normal. Solo quien la recibió. */
  async accept(userId: string, conversationId: string) {
    const c = await this.mine(userId, conversationId);
    if (c.requestStatus === 'NONE') return { state: 'ACTIVE' as ChatState }; // idempotente
    if (c.requesterId === userId) throw new ForbiddenException('No puedes aceptar tu propia solicitud');
    await this.prisma.conversation.update({ where: { id: conversationId }, data: { requestStatus: 'NONE', requesterId: null } });
    if (c.requesterId) this.realtime.emit(c.requesterId, { type: 'conversation', conversationId });
    return { state: 'ACTIVE' as ChatState };
  }

  /** Rechaza la solicitud: quien escribió no podrá enviar más, sin que se le avise. */
  async decline(userId: string, conversationId: string) {
    const c = await this.mine(userId, conversationId);
    if (c.requestStatus === 'NONE' || c.requesterId === userId) throw new ConflictException('No hay una solicitud que rechazar');
    await this.prisma.conversation.update({ where: { id: conversationId }, data: { requestStatus: 'DECLINED' } });
    return { state: 'REQUEST_DECLINED' as ChatState };
  }

  /** Marca la conversación como oída hasta ahora. Idempotente. */
  async markRead(userId: string, conversationId: string) {
    const c = await this.mine(userId, conversationId);
    await this.prisma.conversation.update({
      where: { id: conversationId },
      data: c.userAId === userId ? { lastReadAtA: new Date() } : { lastReadAtB: new Date() },
    });
    this.realtime.emit(userId, { type: 'conversation', conversationId }); // otros dispositivos actualizan su insignia
  }

  /** Solo quien lo envió puede borrarlo (borrado lógico). */
  async remove(userId: string, messageId: string) {
    const m = await this.prisma.message.findFirst({ where: { id: messageId, deletedAt: null } });
    if (!m) throw new NotFoundException('Mensaje no encontrado');
    if (m.senderId !== userId) throw new ForbiddenException('Solo puedes borrar tus mensajes');
    await this.prisma.message.updateMany({ where: { id: messageId, deletedAt: null }, data: { deletedAt: new Date() } });
    const c = await this.prisma.conversation.findUnique({ where: { id: m.conversationId } });
    if (c) for (const u of [c.userAId, c.userBId]) this.realtime.emit(u, { type: 'message', conversationId: c.id });
  }

  /** URL firmada de corta vida; solo las dos personas de la conversación y mientras no haya bloqueo. */
  async play(userId: string, messageId: string) {
    const m = await this.prisma.message.findFirst({ where: { id: messageId, deletedAt: null }, include: { conversation: true } });
    if (!m) throw new NotFoundException('Mensaje no encontrado');
    const c = await this.mine(userId, m.conversationId).catch(() => null);
    if (!c || (await this.isBlocked(userId, this.other(c, userId)))) throw new NotFoundException('Mensaje no encontrado');
    if (m.senderId !== userId && !m.playedAt && this.reveals(m.conversation, m.senderId)) {
      const now = new Date();
      await this.prisma.message.update({ where: { id: m.id }, data: { playedAt: now, deliveredAt: m.deliveredAt ?? now } });
      this.realtime.emit(m.senderId, { type: 'played', conversationId: m.conversationId, messageId: m.id });
    }
    return {
      durationMs: m.durationMs,
      url: await this.storage.presignGet(m.audioKey, MESSAGE_URL_TTL_S),
      expiresInSeconds: MESSAGE_URL_TTL_S,
    };
  }

  /** Mensaje ya creado con este `clientId` (reintento); 409 si ese identificador se usó en otra conversación. */
  private async sentBefore(userId: string, conversationId: string, clientId: string | undefined, c: Conv) {
    if (!clientId) return null;
    const m = await this.prisma.message.findUnique({ where: { senderId_clientId: { senderId: userId, clientId } } });
    if (!m) return null;
    if (m.conversationId !== conversationId) throw new ConflictException('Ese identificador ya se usó en otra conversación');
    return { ...(await this.viewMany([m], userId))[0], state: chatState(c, userId) };
  }

  /** Vistas de varios mensajes, con la tarjeta del mensaje al que responden (o `unavailable` si se borró). */
  private async viewMany(rows: (Parameters<ChatsService['view']>[0] & { replyToId?: string | null })[], me: string) {
    const ids = [...new Set(rows.map((r) => r.replyToId).filter((x): x is string => !!x))];
    const targets = ids.length
      ? await this.prisma.message.findMany({ where: { id: { in: ids } }, select: { id: true, senderId: true, durationMs: true, deletedAt: true } })
      : [];
    const t = new Map(targets.map((x) => [x.id, x]));
    return rows.map((m) => {
      const v = this.view(m, me);
      if (!m.replyToId) return v;
      const x = t.get(m.replyToId);
      return { ...v, replyTo: x && !x.deletedAt ? { id: x.id, mine: x.senderId === me, durationMs: x.durationMs } : { id: m.replyToId, unavailable: true } };
    });
  }

  private view(m: { id: string; conversationId: string; senderId: string; durationMs: number; waveform: unknown; createdAt: Date; deliveredAt: Date | null; playedAt: Date | null }, me: string) {
    const mine = m.senderId === me;
    return {
      id: m.id, conversationId: m.conversationId, mine, durationMs: m.durationMs, waveform: m.waveform, createdAt: m.createdAt,
      // Mis mensajes: enviado → entregado → escuchado. De los que recibo: si ya los oí.
      ...(mine ? { status: m.playedAt ? 'LISTENED' : m.deliveredAt ? 'DELIVERED' : 'SENT' } : { listened: !!m.playedAt }),
    };
  }
}

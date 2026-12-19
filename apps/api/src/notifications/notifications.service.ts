import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { NotificationType, Prisma, PushPlatform } from '@prisma/client';
import { postVisibleWhere } from '../posts/visibility';
import { PrismaService } from '../prisma/prisma.service';
import { PUSH_SENDER, PushMessage, PushSender } from './push';
import { CATEGORY_OF, DEFAULT_PREFS, PrefCategory, Prefs, inQuietHours } from './prefs';

const ACTOR_SELECT = { id: true, username: true, displayName: true } satisfies Prisma.UserSelect;
const clampLimit = (n?: number) => Math.min(Math.max(Number(n) || 20, 1), 50);
const MAX_DEVICES = 10;

export interface NotifyInput {
  userId: string; // destinatario
  actorId: string;
  type: NotificationType;
  postId?: string;
  replyId?: string;
}

const dedupeKey = (n: NotifyInput) =>
  n.type === 'LIKE' ? `LIKE:${n.actorId}:${n.postId}` : n.type === 'REPLY' ? `REPLY:${n.replyId}` : n.type === 'REPLY_LIKE' ? `REPLY_LIKE:${n.actorId}:${n.replyId}` : n.type === 'MENTION' ? `MENTION:${n.actorId}:${n.postId}` : n.type === 'ECHO' ? `ECHO:${n.postId}` : `${n.type}:${n.actorId}`;

@Injectable()
export class NotificationsService {
  private readonly log = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(PUSH_SENDER) private readonly push: PushSender,
  ) {}

  /**
   * Crea el aviso (una sola vez por motivo) y lo envía por push. Nunca rompe la acción que lo origina:
   * un fallo aquí solo se registra.
   */
  /** Preferencias de una persona (por defecto, todo activado). */
  async getPrefs(userId: string): Promise<Prefs> {
    const row = await this.prisma.notificationPreference.findUnique({ where: { userId } });
    return row ? { ...DEFAULT_PREFS, ...row } : { ...DEFAULT_PREFS };
  }

  /** Guarda solo lo que llega (parcial) y devuelve el resultado completo. */
  async setPrefs(userId: string, patch: Partial<Prefs>): Promise<Prefs> {
    const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)); // «no enviado» ≠ «quitar»
    const merged = { ...(await this.getPrefs(userId)), ...given } as Prefs;
    if ((merged.quietStart == null) !== (merged.quietEnd == null)) {
      throw new BadRequestException('El horario de silencio necesita inicio y fin (o ninguno)');
    }
    const { follows, likes, replies, mentions, messages, push, quietStart, quietEnd, utcOffsetMin } = merged;
    const data = { follows, likes, replies, mentions, messages, push, quietStart, quietEnd, utcOffsetMin };
    await this.prisma.notificationPreference.upsert({ where: { userId }, create: { userId, ...data }, update: data });
    return merged;
  }

  /** `true` si el push debe callar ahora (apagado, o dentro del horario de silencio). */
  private pushMuted(p: Prefs) {
    return !p.push || inQuietHours(p);
  }

  async notify(n: NotifyInput): Promise<void> {
    try {
      if (n.userId === n.actorId) return;
      // Si apagó esta familia de avisos, no se crea ni en la bandeja.
      const prefs = await this.getPrefs(n.userId);
      if (!prefs[CATEGORY_OF[n.type] as PrefCategory]) return;
      // Sin avisos entre personas bloqueadas ni de quien la persona silenció.
      const [blocked, muted] = await Promise.all([
        this.prisma.block.count({ where: { OR: [{ blockerId: n.userId, blockedId: n.actorId }, { blockerId: n.actorId, blockedId: n.userId }] } }),
        this.prisma.mute.count({ where: { muterId: n.userId, mutedId: n.actorId } }),
      ]);
      if (blocked > 0 || muted > 0) return;
      const created = await this.prisma.notification.createMany({
        data: [{ userId: n.userId, actorId: n.actorId, type: n.type, postId: n.postId, replyId: n.replyId, dedupeKey: dedupeKey(n) }],
        skipDuplicates: true,
      });
      if (created.count === 1 && !this.pushMuted(prefs)) void this.sendPush(n);
    } catch (e) {
      this.log.warn(`No se pudo crear el aviso: ${(e as Error).message}`);
    }
  }

  /**
   * Push de un mensaje de voz nuevo. No crea aviso en la bandeja (el chat tiene su propio contador
   * de no oídos) y respeta bloqueos y silencios. Nunca lanza.
   */
  async pushMessage(recipientId: string, senderId: string, conversationId: string): Promise<void> {
    try {
      if (!this.push.enabled || recipientId === senderId) return;
      const prefs = await this.getPrefs(recipientId);
      if (!prefs.messages || this.pushMuted(prefs)) return;
      const [blocked, muted, actor] = await Promise.all([
        this.prisma.block.count({ where: { OR: [{ blockerId: recipientId, blockedId: senderId }, { blockerId: senderId, blockedId: recipientId }] } }),
        this.prisma.mute.count({ where: { muterId: recipientId, mutedId: senderId } }),
        this.prisma.user.findUnique({ where: { id: senderId }, select: { username: true, displayName: true } }),
      ]);
      if (blocked > 0 || muted > 0) return;
      const msg: PushMessage = {
        title: 'voist.',
        body: `${actor?.displayName || actor?.username || 'Alguien'} te envió un mensaje de voz`,
        data: { type: 'MESSAGE', conversationId, ...(actor ? { username: actor.username } : {}) },
      };
      const devices = await this.prisma.pushDevice.findMany({ where: { userId: recipientId } });
      for (const d of devices) {
        const r = await this.push.send(d.token, d.platform, msg);
        if (r === 'invalid-token') await this.prisma.pushDevice.deleteMany({ where: { id: d.id } });
      }
    } catch (e) {
      this.log.warn(`Push de mensaje fallido: ${(e as Error).message}`);
    }
  }

  private async message(n: NotifyInput): Promise<PushMessage> {
    const actor = await this.prisma.user.findUnique({ where: { id: n.actorId }, select: { username: true, displayName: true } });
    const who = actor?.displayName || actor?.username || 'Alguien';
    const text: Record<NotificationType, string> = {
      FOLLOW: `${who} empezó a seguirte`,
      FOLLOW_REQUEST: `${who} quiere seguirte`,
      FOLLOW_ACCEPTED: `${who} aceptó tu solicitud`,
      LIKE: `A ${who} le gustó tu audio`,
      REPLY: `${who} respondió a tu audio`,
      REPLY_LIKE: `A ${who} le gustó tu respuesta`,
      MENTION: `${who} te mencionó en un audio`,
      ECHO: `${who} compartió tu audio con una reflexión`,
    };
    return {
      title: 'voist.',
      body: text[n.type],
      data: { type: n.type, ...(n.postId ? { postId: n.postId } : {}), ...(actor ? { username: actor.username } : {}) },
    };
  }

  private async sendPush(n: NotifyInput): Promise<void> {
    if (!this.push.enabled) return;
    try {
      const [devices, msg] = await Promise.all([
        this.prisma.pushDevice.findMany({ where: { userId: n.userId } }),
        this.message(n),
      ]);
      for (const d of devices) {
        const r = await this.push.send(d.token, d.platform, msg);
        if (r === 'invalid-token') await this.prisma.pushDevice.deleteMany({ where: { id: d.id } });
      }
    } catch (e) {
      this.log.warn(`Push fallido: ${(e as Error).message}`);
    }
  }

  /** Lo que esta persona puede ver de sus avisos: sin actores eliminados/bloqueados y sin publicaciones que ya no puede ver. */
  private visible(userId: string): Prisma.NotificationWhereInput {
    return {
      userId,
      actor: {
        deletedAt: null,
        NOT: { OR: [{ blocksMade: { some: { blockedId: userId } } }, { blockedBy: { some: { blockerId: userId } } }] },
      },
      OR: [{ postId: null }, { post: postVisibleWhere(userId) }],
    };
  }

  async list(userId: string, cursor?: string, limit?: number) {
    const take = clampLimit(limit);
    const rows = await this.prisma.notification.findMany({
      where: this.visible(userId),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      include: { actor: { select: ACTOR_SELECT }, post: { select: { id: true, title: true } } },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const items = rows.slice(0, take);
    return {
      items: items.map((r) => ({
        id: r.id, type: r.type, actor: r.actor, postId: r.postId, postTitle: r.post?.title ?? null,
        replyId: r.replyId, createdAt: r.createdAt, read: r.readAt !== null,
      })),
      nextCursor: rows.length > take ? items[items.length - 1].id : null,
    };
  }

  async unreadCount(userId: string) {
    return { count: await this.prisma.notification.count({ where: { ...this.visible(userId), readAt: null } }) };
  }

  /** Marca como leídos los indicados (o todos). Solo los propios. */
  async markRead(userId: string, ids?: string[]) {
    await this.prisma.notification.updateMany({
      where: { userId, readAt: null, ...(ids ? { id: { in: ids } } : {}) },
      data: { readAt: new Date() },
    });
  }

  // ───────────────────────── dispositivos push ─────────────────────────

  /** Un token es de un solo dispositivo: si otra persona inicia sesión ahí, el token cambia de dueño. */
  async registerDevice(userId: string, token: string, platform: PushPlatform) {
    await this.prisma.pushDevice.upsert({
      where: { token },
      create: { userId, token, platform },
      update: { userId, platform, lastSeenAt: new Date() },
    });
    const all = await this.prisma.pushDevice.findMany({ where: { userId }, orderBy: { lastSeenAt: 'desc' }, select: { id: true } });
    if (all.length > MAX_DEVICES) {
      await this.prisma.pushDevice.deleteMany({ where: { id: { in: all.slice(MAX_DEVICES).map((d) => d.id) } } });
    }
  }

  async removeDevice(userId: string, token: string) {
    await this.prisma.pushDevice.deleteMany({ where: { userId, token } });
  }
}

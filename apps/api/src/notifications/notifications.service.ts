import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { NotificationType, Prisma, PushPlatform } from '@prisma/client';
import { postVisibleWhere } from '../posts/visibility';
import { PrismaService } from '../prisma/prisma.service';
import { PUSH_SENDER, PushMessage, PushSender } from './push';
import { groupNotifications, MAX_GROUP_ACTORS } from './group';
import { linkFor } from './links';
import { CATEGORY_OF, DEFAULT_PREFS, PrefCategory, Prefs, inQuietHours } from './prefs';

const ACTOR_SELECT = { id: true, username: true, displayName: true } satisfies Prisma.UserSelect;
const clampLimit = (n?: number) => Math.min(Math.max(Number(n) || 20, 1), 50);
const MAX_DEVICES = 10;

export type SecurityCode =
  | 'NEW_LOGIN' | 'PASSWORD_RESET' | 'SESSIONS_REVOKED'
  // Avisos de moderación (F11): tampoco se pueden apagar, porque la persona tiene derecho a saberlo y a apelar.
  | 'SANCTION_WARNING' | 'CONTENT_REMOVED' | 'CONTENT_HIDDEN' | 'CONTENT_RESTORED' | 'APPEAL_UPHELD' | 'APPEAL_OVERTURNED';

const SECURITY_TEXT: Record<SecurityCode, string> = {
  NEW_LOGIN: 'Iniciaron sesión en un dispositivo nuevo. Si no fuiste tú, cambia tu contraseña.',
  PASSWORD_RESET: 'Se cambió la contraseña de tu cuenta. Si no fuiste tú, escríbenos de inmediato.',
  SESSIONS_REVOKED: 'Cerramos todas tus sesiones por actividad sospechosa. Vuelve a iniciar sesión.',
  SANCTION_WARNING: 'Recibiste una advertencia por incumplir las normas de la comunidad. Puedes apelarla.',
  CONTENT_REMOVED: 'Retiramos una de tus publicaciones por incumplir las normas. Puedes apelar.',
  CONTENT_HIDDEN: 'Ocultamos una de tus publicaciones mientras la revisamos.',
  CONTENT_RESTORED: 'Revisamos tu publicación y volvió a estar visible.',
  APPEAL_UPHELD: 'Revisamos tu apelación y mantenemos la decisión.',
  APPEAL_OVERTURNED: 'Revisamos tu apelación y revocamos la sanción.',
};

export interface NotifyInput {
  userId: string; // destinatario
  actorId: string;
  type: Exclude<NotificationType, 'SECURITY'>;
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

  /**
   * Alerta de seguridad (F10.08): avisa de algo que afecta a la cuenta. A diferencia de lo demás no se puede apagar por
   * familia ni se calla en el horario de silencio (solo el interruptor general de push la deja en la bandeja sin sonar).
   * `unique` evita repetir la misma alerta (p. ej. el mismo dispositivo nuevo). Nunca lanza.
   */
  async notifySecurity(userId: string, code: SecurityCode, unique: string): Promise<void> {
    try {
      const created = await this.prisma.notification.createMany({
        data: [{ userId, actorId: null, type: 'SECURITY', code, dedupeKey: `SECURITY:${code}:${unique}` }],
        skipDuplicates: true,
      });
      if (created.count !== 1 || !this.push.enabled) return;
      const prefs = await this.getPrefs(userId);
      if (!prefs.push) return;
      const devices = await this.prisma.pushDevice.findMany({ where: { userId } });
      const msg: PushMessage = { title: 'voist. · Seguridad', body: SECURITY_TEXT[code], data: { type: 'SECURITY', code, link: linkFor({ type: 'SECURITY', code }) }, collapseKey: `SECURITY:${code}` };
      await this.deliver(devices, msg);
    } catch (e) {
      this.log.warn(`No se pudo crear la alerta de seguridad: ${(e as Error).message}`);
    }
  }

  /** Envía a cada dispositivo y borra los tokens que el proveedor da por inválidos. */
  private async deliver(devices: { id: string; token: string; platform: 'ANDROID' | 'IOS' }[], msg: PushMessage) {
    for (const d of devices) {
      const r = await this.push.send(d.token, d.platform, msg);
      if (r === 'invalid-token') await this.prisma.pushDevice.deleteMany({ where: { id: d.id } });
    }
  }

  async notify(n: NotifyInput): Promise<void> {
    try {
      if (n.userId === n.actorId || !n.actorId) return;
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
        data: { type: 'MESSAGE', conversationId, link: linkFor({ type: 'MESSAGE', conversationId }), ...(actor ? { username: actor.username } : {}) },
        collapseKey: `MESSAGE:${conversationId}`,
      };
      await this.deliver(await this.prisma.pushDevice.findMany({ where: { userId: recipientId } }), msg);
    } catch (e) {
      this.log.warn(`Push de mensaje fallido: ${(e as Error).message}`);
    }
  }

  private async message(n: NotifyInput): Promise<PushMessage> {
    const actor = await this.prisma.user.findUnique({ where: { id: n.actorId }, select: { username: true, displayName: true } });
    const who = actor?.displayName || actor?.username || 'Alguien';
    const text: Record<Exclude<NotificationType, 'SECURITY'>, string> = {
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
      data: {
        type: n.type, link: linkFor({ type: n.type, postId: n.postId, replyId: n.replyId, username: actor?.username }),
        ...(n.postId ? { postId: n.postId } : {}), ...(actor ? { username: actor.username } : {}),
      },
      collapseKey: dedupeKey(n),
    };
  }

  private async sendPush(n: NotifyInput): Promise<void> {
    if (!this.push.enabled) return;
    try {
      const [devices, msg] = await Promise.all([
        this.prisma.pushDevice.findMany({ where: { userId: n.userId } }),
        this.message(n),
      ]);
      await this.deliver(devices, msg);
    } catch (e) {
      this.log.warn(`Push fallido: ${(e as Error).message}`);
    }
  }

  /** Lo que esta persona puede ver de sus avisos: sin actores eliminados/bloqueados y sin publicaciones que ya no puede ver. */
  private visible(userId: string): Prisma.NotificationWhereInput {
    return {
      userId,
      AND: [
        // Las alertas de seguridad no tienen actor; el resto, solo de quien sigue activo y sin bloqueo.
        {
          OR: [
            { actorId: null },
            { actor: { is: { deletedAt: null, NOT: { OR: [{ blocksMade: { some: { blockedId: userId } } }, { blockedBy: { some: { blockerId: userId } } }] } } } },
          ],
        },
        { OR: [{ postId: null }, { post: postVisibleWhere(userId) }] },
      ],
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
    // F10.13: avisos parecidos (me gusta en lo mismo, nuevos seguidores) salen como uno solo con `count` y `ids`.
    return {
      items: groupNotifications(items).map(({ head: r, rows: all }) => ({
        id: r.id, type: r.type, code: r.code, actor: r.actor, postId: r.postId, postTitle: r.post?.title ?? null,
        replyId: r.replyId, createdAt: r.createdAt, read: all.every((x) => x.readAt !== null),
        link: linkFor({ type: r.type, postId: r.postId, replyId: r.replyId, username: r.actor?.username, code: r.code }),
        count: all.length,
        actors: all.filter((x) => x.actor).slice(0, MAX_GROUP_ACTORS).map((x) => x.actor),
        ids: all.map((x) => x.id),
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

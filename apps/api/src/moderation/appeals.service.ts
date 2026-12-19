import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { AppealStatus, ModerationActionType } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { APPEAL_WINDOW_DAYS, SanctionsService } from './sanctions.service';

const clampLimit = (n?: number) => Math.min(Math.max(Number(n) || 20, 1), 50);
const DAY = 86_400_000;

/** Apelaciones (F11.18): una por sanción, dentro de un plazo, y las resuelve alguien distinto de quien sancionó. */
@Injectable()
export class AppealsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sanctions: SanctionsService,
    private readonly notifications: NotificationsService,
  ) {}

  async create(userId: string, sanctionId: string, message: string) {
    const s = await this.prisma.sanction.findFirst({ where: { id: sanctionId, userId }, include: { appeals: { select: { id: true } } } });
    if (!s) throw new NotFoundException('Sanción no encontrada');
    if (s.revokedAt) throw new ConflictException('Esa sanción ya fue revocada');
    if (s.appeals.length) throw new ConflictException('Ya apelaste esta sanción');
    if (Date.now() - s.createdAt.getTime() > APPEAL_WINDOW_DAYS * DAY) throw new ConflictException(`El plazo para apelar es de ${APPEAL_WINDOW_DAYS} días`);
    const a = await this.prisma.appeal.create({ data: { sanctionId, userId, message: message.trim() } });
    return { id: a.id, status: a.status };
  }

  /** Quien está suspendido no puede iniciar sesión, así que se identifica con sus credenciales. */
  async createWithCredentials(identifier: string, password: string, sanctionId: string, message: string) {
    const id = identifier.toLowerCase();
    const user = await this.prisma.user.findFirst({ where: { OR: [{ email: id }, { username: id }] } });
    const ok = user?.passwordHash ? await bcrypt.compare(password, user.passwordHash) : false;
    if (!user || !ok) throw new UnauthorizedException('Credenciales inválidas');
    return this.create(user.id, sanctionId, message);
  }

  /** Para quien tiene la cuenta suspendida: su historial con las mismas credenciales. */
  async historyWithCredentials(identifier: string, password: string) {
    const id = identifier.toLowerCase();
    const user = await this.prisma.user.findFirst({ where: { OR: [{ email: id }, { username: id }] } });
    const ok = user?.passwordHash ? await bcrypt.compare(password, user.passwordHash) : false;
    if (!user || !ok) throw new UnauthorizedException('Credenciales inválidas');
    return { items: await this.sanctions.history(user.id) };
  }

  async list(status: AppealStatus | undefined, cursor?: string, limit?: number) {
    const take = clampLimit(limit);
    const rows = await this.prisma.appeal.findMany({
      where: status ? { status } : {}, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: take + 1,
      include: { sanction: true },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, take);
    const users = await this.prisma.user.findMany({ where: { id: { in: [...new Set(page.map((a) => a.userId))] } }, select: { id: true, username: true } });
    const name = new Map(users.map((u) => [u.id, u.username]));
    return {
      items: page.map((a) => ({
        id: a.id, status: a.status, message: a.message, createdAt: a.createdAt, resolvedAt: a.resolvedAt, resolution: a.resolution,
        user: { id: a.userId, username: name.get(a.userId) ?? null },
        sanction: { id: a.sanction.id, type: a.sanction.type, reason: a.sanction.reason, createdAt: a.sanction.createdAt, moderatorId: a.sanction.moderatorId },
      })),
      nextCursor: rows.length > take ? page[page.length - 1].id : null,
    };
  }

  async resolve(admin: { id: string }, appealId: string, decision: 'UPHELD' | 'OVERTURNED', note?: string) {
    const a = await this.prisma.appeal.findUnique({ where: { id: appealId }, include: { sanction: true } });
    if (!a) throw new NotFoundException('Apelación no encontrada');
    if (a.status !== 'OPEN') throw new ConflictException('Esta apelación ya está resuelta');
    // Que la revise otra persona: nadie corrige su propia decisión.
    if (a.sanction.moderatorId === admin.id) throw new ForbiddenException('La apelación debe revisarla otra persona del equipo');
    const claimed = await this.prisma.appeal.updateMany({
      where: { id: appealId, status: 'OPEN' },
      data: { status: decision, resolvedAt: new Date(), resolvedById: admin.id, resolution: note?.slice(0, 500) ?? null },
    });
    if (!claimed.count) throw new ConflictException('Esta apelación ya está resuelta');

    if (decision === 'OVERTURNED') {
      const s = a.sanction;
      await this.prisma.sanction.update({ where: { id: s.id }, data: { revokedAt: new Date() } });
      if (s.type === 'SUSPENSION' || s.type === 'BAN') {
        // Solo se reactiva la cuenta si no quedan otras restricciones vigentes.
        const others = await this.prisma.sanction.count({
          where: { userId: s.userId, id: { not: s.id }, type: { in: ['SUSPENSION', 'BAN'] }, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
        });
        if (!others) await this.sanctions.lift(s.userId);
      } else if (s.type === 'REMOVAL' && s.contentType === 'POST' && s.contentId) {
        // Las publicaciones se restauran; respuestas y mensajes retirados siguen retirados (ver ROADMAP).
        await this.prisma.post.updateMany({ where: { id: s.contentId }, data: { deletedAt: null, hiddenAt: null } });
        await this.prisma.moderationAction.create({ data: { moderatorId: admin.id, targetType: 'POST', targetId: s.contentId, action: ModerationActionType.RESTORE_CONTENT, note: note ?? null } });
      }
    }
    await this.prisma.moderationAction.create({
      data: { moderatorId: admin.id, targetType: 'USER', targetId: a.userId, action: ModerationActionType.RESOLVE_APPEAL, note: `${decision}${note ? `: ${note}` : ''}` },
    });
    await this.notifications.notifySecurity(a.userId, decision === 'UPHELD' ? 'APPEAL_UPHELD' : 'APPEAL_OVERTURNED', a.id);
    return { id: appealId, status: decision };
  }
}

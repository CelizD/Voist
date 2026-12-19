import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ReportTarget, Sanction, SanctionType } from '@prisma/client';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';

/** Quien puede apelar una sanción lo tiene este tiempo desde que se le impuso. */
export const APPEAL_WINDOW_DAYS = 30;
export const MAX_SUSPENSION_DAYS = 365;
const DAY = 86_400_000;

export interface SanctionView {
  id: string; type: SanctionType; reason: string; createdAt: Date; expiresAt: Date | null; revokedAt: Date | null;
  active: boolean; appealable: boolean; appeal: { id: string; status: string; createdAt: Date; resolvedAt: Date | null } | null;
}

/** Sanciones a personas (F11.16-F11.19): avisos, retiradas, suspensión temporal y baja. Todas quedan en el historial. */
@Injectable()
export class SanctionsService {
  constructor(private readonly prisma: PrismaService, private readonly notifications: NotificationsService) {}

  private isActive(s: Pick<Sanction, 'type' | 'expiresAt' | 'revokedAt'>, now = new Date()) {
    if (s.revokedAt) return false;
    if (s.type === 'SUSPENSION') return !s.expiresAt || s.expiresAt > now;
    return s.type === 'BAN';
  }

  /** Historial de la persona, con lo que le hace falta para apelar. `forAdmin` añade quién sancionó. */
  async history(userId: string, forAdmin = false): Promise<(SanctionView & { moderatorId?: string; reportId?: string | null })[]> {
    const rows = await this.prisma.sanction.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 200, include: { appeals: { orderBy: { createdAt: 'desc' }, take: 1 } } });
    const now = new Date();
    return rows.map((s) => {
      const a = s.appeals[0] ?? null;
      return {
        id: s.id, type: s.type, reason: s.reason, createdAt: s.createdAt, expiresAt: s.expiresAt, revokedAt: s.revokedAt,
        active: this.isActive(s, now),
        appealable: !s.revokedAt && !a && now.getTime() - s.createdAt.getTime() <= APPEAL_WINDOW_DAYS * DAY,
        appeal: a ? { id: a.id, status: a.status, createdAt: a.createdAt, resolvedAt: a.resolvedAt } : null,
        ...(forAdmin ? { moderatorId: s.moderatorId, reportId: s.reportId } : {}),
      };
    });
  }

  async warn(moderatorId: string, userId: string, reason: string, reportId?: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    if (user.role !== 'USER') throw new ForbiddenException('No se puede sancionar a una cuenta del equipo');
    const s = await this.prisma.sanction.create({ data: { userId, type: 'WARNING', reason: reason.slice(0, 500), reportId, moderatorId } });
    await this.notifications.notifySecurity(userId, 'SANCTION_WARNING', s.id);
    return s;
  }

  /** Deja constancia de que se retiró algo suyo (se puede apelar y, si prospera, se restaura). */
  async recordRemoval(moderatorId: string, userId: string, reason: string, content: { type: ReportTarget; id: string }, reportId?: string) {
    const s = await this.prisma.sanction.create({
      data: { userId, type: 'REMOVAL', reason: reason.slice(0, 500), reportId, moderatorId, contentType: content.type, contentId: content.id },
    });
    await this.notifications.notifySecurity(userId, 'CONTENT_REMOVED', s.id);
    return s;
  }

  /** Suspensión (temporal si hay `days`) o baja permanente. Cierra las sesiones y oculta la cuenta. */
  async restrict(moderatorId: string, userId: string, kind: 'SUSPENSION' | 'BAN', reason: string, opts: { days?: number; reportId?: string } = {}) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    if (user.role !== 'USER') throw new ForbiddenException('No se puede sancionar a una cuenta del equipo');
    if (user.bannedAt) throw new ConflictException('Esa cuenta ya fue dada de baja');
    if (kind === 'SUSPENSION' && user.suspendedAt && (!user.suspendedUntil || user.suspendedUntil > new Date())) {
      throw new ConflictException('Esa cuenta ya está suspendida');
    }
    const now = new Date();
    const expiresAt = kind === 'SUSPENSION' && opts.days ? new Date(now.getTime() + Math.min(opts.days, MAX_SUSPENSION_DAYS) * DAY) : null;
    const [, s] = await this.prisma.$transaction([
      // `deletedAt` hace que todo (perfil, publicaciones, respuestas, chats) deje de verse; `suspendedAt` lo distingue de un borrado propio.
      this.prisma.user.update({
        where: { id: userId },
        data: { suspendedAt: now, suspensionReason: reason.slice(0, 500), suspendedUntil: expiresAt, bannedAt: kind === 'BAN' ? now : null, deletedAt: user.deletedAt ?? now },
      }),
      this.prisma.sanction.create({ data: { userId, type: kind, reason: reason.slice(0, 500), reportId: opts.reportId, moderatorId, expiresAt } }),
      this.prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } }),
    ]);
    return s;
  }

  /** Levanta la suspensión o la baja y revoca esas sanciones del historial. */
  async lift(userId: string) {
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { suspendedAt: null, suspensionReason: null, suspendedUntil: null, bannedAt: null, deletedAt: null } }),
      this.prisma.sanction.updateMany({ where: { userId, type: { in: ['SUSPENSION', 'BAN'] }, revokedAt: null }, data: { revokedAt: now } }),
    ]);
  }

  /** Barrido de suspensiones temporales vencidas: devuelve cuántas cuentas se reactivaron. */
  async liftExpired(now = new Date()): Promise<number> {
    const res = await this.prisma.user.updateMany({
      where: { suspendedAt: { not: null }, bannedAt: null, suspendedUntil: { lte: now } },
      data: { suspendedAt: null, suspensionReason: null, suspendedUntil: null, deletedAt: null },
    });
    return res.count;
  }
}

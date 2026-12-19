import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ModerationActionType, Prisma, ReportStatus, Role } from '@prisma/client';
import { StorageService } from '../audio/storage.service';
import { InteractionsService } from '../interactions/interactions.service';
import { PrismaService } from '../prisma/prisma.service';

const PREVIEW_TTL_S = 300;
const clampLimit = (n?: number) => Math.min(Math.max(Number(n) || 20, 1), 50);
const USER_SELECT = { id: true, username: true, displayName: true, role: true, suspendedAt: true, deletedAt: true } satisfies Prisma.UserSelect;
const RANK: Record<Role, number> = { USER: 0, MODERATOR: 1, ADMIN: 2, SUPERADMIN: 3 };

export type ResolveAction = 'DISMISS' | 'REMOVE_CONTENT' | 'SUSPEND_USER';

/** Cola de denuncias y acciones de moderación (todo queda en `ModerationAction`). */
@Injectable()
export class ModerationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly interactions: InteractionsService,
  ) {}

  async list(status: ReportStatus | undefined, cursor?: string, limit?: number) {
    const take = clampLimit(limit);
    const rows = await this.prisma.report.findMany({
      where: status ? { status } : {},
      // Lo más denunciado no importa tanto como lo más antiguo sin atender.
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: take + 1,
      include: { reporter: { select: { username: true } } },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, take);
    const owners = await this.prisma.user.findMany({ where: { id: { in: [...new Set(page.map((r) => r.targetOwnerId))] } }, select: USER_SELECT });
    const byId = new Map(owners.map((u) => [u.id, u]));
    const items = await Promise.all(page.map(async (r) => ({
      id: r.id, status: r.status, targetType: r.targetType, targetId: r.targetId, reason: r.reason, createdAt: r.createdAt,
      reporter: r.reporter.username, owner: byId.get(r.targetOwnerId) ?? null,
      openReportsOnTarget: await this.prisma.report.count({ where: { targetType: r.targetType, targetId: r.targetId, status: 'OPEN' } }),
    })));
    return { items, nextCursor: rows.length > take ? page[page.length - 1].id : null };
  }

  /** El informe con lo denunciado (incluido el audio, con URL firmada de 5 min) y las demás denuncias de lo mismo. */
  async detail(reportId: string) {
    const r = await this.prisma.report.findUnique({ where: { id: reportId }, include: { reporter: { select: { username: true } } } });
    if (!r) throw new NotFoundException('Denuncia no encontrada');
    const owner = await this.prisma.user.findUnique({ where: { id: r.targetOwnerId }, select: USER_SELECT });
    let target: Record<string, unknown> = { type: r.targetType, id: r.targetId, exists: false };
    let audioKey: string | null | undefined;
    if (r.targetType === 'POST') {
      const p = await this.prisma.post.findUnique({ where: { id: r.targetId } });
      if (p) { target = { type: 'POST', id: p.id, exists: true, removed: !!p.deletedAt, title: p.title, description: p.description, durationMs: p.durationMs, audience: p.audience }; audioKey = p.audioKey; }
    } else if (r.targetType === 'REPLY') {
      const x = await this.prisma.reply.findUnique({ where: { id: r.targetId } });
      if (x) { target = { type: 'REPLY', id: x.id, exists: true, removed: !!x.deletedAt, postId: x.postId, durationMs: x.durationMs }; audioKey = x.audioKey; }
    } else if (r.targetType === 'MESSAGE') {
      const m = await this.prisma.message.findUnique({ where: { id: r.targetId } });
      if (m) { target = { type: 'MESSAGE', id: m.id, exists: true, removed: !!m.deletedAt, durationMs: m.durationMs }; audioKey = m.audioKey; }
    } else {
      const u = await this.prisma.user.findUnique({ where: { id: r.targetId }, select: { ...USER_SELECT, bio: true } });
      if (u) target = { type: 'USER', id: u.id, exists: true, removed: !!u.deletedAt, username: u.username, bio: u.bio };
    }
    // Los mensajes privados no se oyen sin más: hay que pedir acceso con una justificación (queda auditado).
    const isPrivate = r.targetType === 'MESSAGE';
    const previewUrl = audioKey && !isPrivate ? await this.storage.presignGet(audioKey, PREVIEW_TTL_S) : null;
    const others = await this.prisma.report.findMany({
      where: { targetType: r.targetType, targetId: r.targetId, NOT: { id: r.id } }, orderBy: { createdAt: 'asc' }, take: 50,
      select: { id: true, reason: true, details: true, status: true, createdAt: true, reporter: { select: { username: true } } },
    });
    return {
      report: { id: r.id, status: r.status, reason: r.reason, details: r.details, createdAt: r.createdAt, resolvedAt: r.resolvedAt, resolution: r.resolution, reporter: r.reporter.username },
      owner, target, previewUrl, previewExpiresInSeconds: previewUrl ? PREVIEW_TTL_S : null,
      privateAudio: isPrivate && !!audioKey, // hay audio, pero solo con `POST /reports/:id/access`
      others: others.map((o) => ({ ...o, reporter: o.reporter.username })),
    };
  }

  /**
   * Acceso justificado al audio de un mensaje privado denunciado (Plan Maestro, pág. 38: autorizado, justificado
   * y auditado). Cada petición deja una fila en `ModerationAction`, y solo sirve mientras la denuncia siga abierta.
   */
  async accessPrivate(moderator: { id: string }, reportId: string, justification: string) {
    const r = await this.prisma.report.findUnique({ where: { id: reportId } });
    if (!r) throw new NotFoundException('Denuncia no encontrada');
    if (r.targetType !== 'MESSAGE') throw new BadRequestException('Solo los mensajes privados piden justificación para oírse');
    if (r.status !== 'OPEN') throw new ConflictException('Esta denuncia ya está resuelta');
    const m = await this.prisma.message.findUnique({ where: { id: r.targetId } });
    if (!m || m.deletedAt) throw new NotFoundException('El mensaje ya no existe');
    // Primero se registra y luego se entrega: si el registro falla, no hay audio.
    await this.prisma.moderationAction.create({
      data: { moderatorId: moderator.id, reportId, targetType: 'MESSAGE', targetId: m.id, action: ModerationActionType.ACCESS_PRIVATE_CONTENT, note: justification.trim() },
    });
    return { previewUrl: await this.storage.presignGet(m.audioKey, PREVIEW_TTL_S), previewExpiresInSeconds: PREVIEW_TTL_S };
  }

  async resolve(moderator: { id: string; role: Role }, reportId: string, action: ResolveAction, note?: string) {
    const report = await this.prisma.report.findUnique({ where: { id: reportId } });
    if (!report) throw new NotFoundException('Denuncia no encontrada');
    if (report.status !== 'OPEN') throw new ConflictException('Esta denuncia ya está resuelta');
    const now = new Date();
    const resolution = `${action}${note ? `: ${note}` : ''}`;
    const sameTarget = { targetType: report.targetType, targetId: report.targetId, status: 'OPEN' as const };
    const close = (where: Prisma.ReportWhereInput, status: ReportStatus) =>
      this.prisma.report.updateMany({ where, data: { status, resolvedAt: now, resolvedById: moderator.id, resolution } });

    if (action === 'DISMISS') {
      await close(sameTarget, 'DISMISSED');
    } else if (action === 'REMOVE_CONTENT') {
      if (report.targetType === 'USER') throw new BadRequestException('Una persona no es contenido: usa suspender');
      await this.removeContent(report.targetType, report.targetId);
      await close(sameTarget, 'ACTIONED');
    } else {
      if (RANK[moderator.role] < RANK.ADMIN) throw new ForbiddenException('Solo un administrador puede suspender cuentas');
      await this.suspend(report.targetOwnerId, note ?? report.reason);
      // La cuenta ya está atendida: se cierran todas sus denuncias abiertas.
      await close({ targetOwnerId: report.targetOwnerId, status: 'OPEN' }, 'ACTIONED');
    }
    await this.prisma.moderationAction.create({
      // Suspender actúa sobre la persona, aunque la denuncia fuera de una publicación.
      data: action === 'SUSPEND_USER'
        ? { moderatorId: moderator.id, reportId, targetType: 'USER', targetId: report.targetOwnerId, action, note: note ?? null }
        : { moderatorId: moderator.id, reportId, targetType: report.targetType, targetId: report.targetId, action, note: note ?? null },
    });
    return { id: reportId, status: action === 'DISMISS' ? 'DISMISSED' : 'ACTIONED' };
  }

  private async removeContent(type: 'POST' | 'REPLY' | 'MESSAGE', id: string) {
    const now = new Date();
    if (type === 'POST') {
      await this.prisma.post.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: now } });
    } else if (type === 'MESSAGE') {
      await this.prisma.message.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: now } });
    } else {
      const reply = await this.prisma.reply.findFirst({ where: { id, deletedAt: null } });
      if (reply) await this.interactions.removeReply(reply);
    }
  }

  private async suspend(userId: string, reason: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    if (user.role !== 'USER') throw new ForbiddenException('No se puede suspender a una cuenta del equipo');
    const now = new Date();
    // `deletedAt` hace que todo (perfil, publicaciones, respuestas, chats) deje de verse; `suspendedAt` lo distingue de un borrado propio.
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { suspendedAt: now, suspensionReason: reason.slice(0, 500), deletedAt: user.deletedAt ?? now } }),
      this.prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } }),
    ]);
  }

  /** Levanta una suspensión (solo administradores). */
  async restoreUser(moderator: { id: string; role: Role }, userId: string, note?: string) {
    if (RANK[moderator.role] < RANK.ADMIN) throw new ForbiddenException('Solo un administrador puede restaurar cuentas');
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || !user.suspendedAt) throw new NotFoundException('Esa cuenta no está suspendida');
    await this.prisma.user.update({ where: { id: userId }, data: { suspendedAt: null, suspensionReason: null, deletedAt: null } });
    await this.prisma.moderationAction.create({
      data: { moderatorId: moderator.id, targetType: 'USER', targetId: userId, action: ModerationActionType.RESTORE_USER, note: note ?? null },
    });
  }
}

import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { IncidentSeverity, IncidentStatus, Prisma, Role } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { matchStep, newSecret, otpauthUrl, seal, unseal } from './totp';

const RANK: Record<Role, number> = { USER: 0, MODERATOR: 1, ADMIN: 2, SUPERADMIN: 3 };
const clampLimit = (n?: number) => Math.min(Math.max(Number(n) || 20, 1), 100);
/** Una sesión con segundo factor dura poco: pasada la media hora se vuelve a pedir el código. */
export const MFA_SESSION = '30m';
/** Un audio en UPLOADING/PROCESSING más de esto se da por atascado. */
export const STUCK_AFTER_MS = 15 * 60_000;
const DAY = 86_400_000;
const num = (v: unknown) => Number(v ?? 0);

export interface Actor { id: string; role: Role }

@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService, private readonly jwt: JwtService) {}

  // ───────────── auditoría (F12.11) ─────────────
  audit(actorId: string, action: string, target?: { type: string; id: string }, meta?: Prisma.InputJsonValue) {
    return this.prisma.auditLog.create({ data: { actorId, action, targetType: target?.type, targetId: target?.id, meta } });
  }

  async auditList(q: { source?: 'admin' | 'moderation'; actorId?: string; action?: string; cursor?: string; limit?: number }) {
    const take = clampLimit(q.limit);
    const cursor: { cursor?: { id: string }; skip?: number } = q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {};
    if (q.source === 'moderation') {
      const rows = await this.prisma.moderationAction.findMany({
        where: { ...(q.actorId ? { moderatorId: q.actorId } : {}), ...(q.action ? { action: q.action as never } : {}) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1, ...cursor,
      });
      return { items: rows.slice(0, take).map((r) => ({ id: r.id, at: r.createdAt, actorId: r.moderatorId, action: r.action, targetType: r.targetType, targetId: r.targetId, note: r.note })), nextCursor: rows.length > take ? rows[take - 1].id : null };
    }
    const rows = await this.prisma.auditLog.findMany({
      where: { ...(q.actorId ? { actorId: q.actorId } : {}), ...(q.action ? { action: q.action } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1, ...cursor,
    });
    return { items: rows.slice(0, take).map((r) => ({ id: r.id, at: r.createdAt, actorId: r.actorId, action: r.action, targetType: r.targetType, targetId: r.targetId, meta: r.meta })), nextCursor: rows.length > take ? rows[take - 1].id : null };
  }

  // ───────────── segundo factor (F12.01) ─────────────
  private async staff(userId: string) {
    const u = await this.prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
    if (!u || u.role === 'USER') throw new ForbiddenException('Solo el personal usa el panel');
    return u;
  }

  async mfaStatus(userId: string) {
    const u = await this.staff(userId);
    return { enabled: !!u.mfaEnabledAt, required: process.env.ADMIN_MFA !== 'off' };
  }

  /** Genera un secreto nuevo (sin activarlo). Mientras no se confirme con un código, se puede repetir. */
  async mfaSetup(userId: string) {
    const u = await this.staff(userId);
    if (u.mfaEnabledAt) throw new ConflictException('El segundo factor ya está activo');
    const secret = newSecret();
    await this.prisma.user.update({ where: { id: userId }, data: { mfaSecret: seal(secret), mfaLastStep: null } });
    return { secret, otpauthUrl: otpauthUrl(secret, u.email) };
  }

  /** Comprueba el código, anota el intervalo (no se reutiliza) y devuelve el token con `mfa`. */
  private async check(userId: string, code: string, activating: boolean) {
    const u = await this.staff(userId);
    if (!u.mfaSecret) throw new BadRequestException('Primero genera el secreto');
    if (activating === !!u.mfaEnabledAt) throw new ConflictException(activating ? 'El segundo factor ya está activo' : 'Activa primero el segundo factor');
    const step = matchStep(unseal(u.mfaSecret), code);
    if (step === null || (u.mfaLastStep !== null && step <= u.mfaLastStep)) throw new UnauthorizedException('Código incorrecto o ya usado');
    // `updateMany` con la condición evita que dos peticiones usen el mismo código a la vez.
    const won = await this.prisma.user.updateMany({
      where: { id: userId, OR: [{ mfaLastStep: null }, { mfaLastStep: { lt: step } }] },
      data: { mfaLastStep: step, ...(activating ? { mfaEnabledAt: new Date() } : {}) },
    });
    if (!won.count) throw new UnauthorizedException('Código incorrecto o ya usado');
    return u;
  }

  private async mfaToken(u: { id: string; role: Role }) {
    return { accessToken: await this.jwt.signAsync({ sub: u.id, role: u.role, mfa: true }, { expiresIn: MFA_SESSION }), expiresIn: MFA_SESSION };
  }

  async mfaEnable(userId: string, code: string) {
    const u = await this.check(userId, code, true);
    await this.audit(userId, 'MFA_ENABLED', { type: 'USER', id: userId });
    return this.mfaToken(u);
  }

  async mfaVerify(userId: string, code: string) {
    const u = await this.check(userId, code, false);
    return this.mfaToken(u);
  }

  /** Quien perdió el dispositivo: solo un SUPERADMIN lo restablece (y queda registrado). */
  async mfaReset(actor: Actor, userId: string) {
    if (actor.role !== 'SUPERADMIN') throw new ForbiddenException('Solo un superadministrador restablece el segundo factor');
    const u = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!u || u.role === 'USER') throw new NotFoundException('Esa cuenta no es del personal');
    await this.prisma.user.update({ where: { id: userId }, data: { mfaSecret: null, mfaEnabledAt: null, mfaLastStep: null } });
    await this.audit(actor.id, 'MFA_RESET', { type: 'USER', id: userId });
  }

  // ───────────── dashboard y métricas (F12.02, F12.13) ─────────────
  async dashboard() {
    const now = new Date();
    const since = new Date(now.getTime() - DAY);
    const stuckBefore = new Date(now.getTime() - STUCK_AFTER_MS);
    const [users, newUsers, suspended, posts, newPosts, hidden, open, overdue, critical, appeals, audio, stuck, incidents] = await Promise.all([
      this.prisma.user.count({ where: { deletedAt: null } }),
      this.prisma.user.count({ where: { createdAt: { gte: since } } }),
      this.prisma.user.count({ where: { suspendedAt: { not: null } } }),
      this.prisma.post.count({ where: { deletedAt: null } }),
      this.prisma.post.count({ where: { createdAt: { gte: since } } }),
      this.prisma.post.count({ where: { hiddenAt: { not: null }, deletedAt: null } }),
      this.prisma.report.count({ where: { status: 'OPEN' } }),
      this.prisma.report.count({ where: { status: 'OPEN', dueAt: { lt: now } } }),
      this.prisma.report.count({ where: { status: 'OPEN', severity: 'CRITICAL' } }),
      this.prisma.appeal.count({ where: { status: 'OPEN' } }),
      this.prisma.audioAsset.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.audioAsset.count({ where: { status: { in: ['UPLOADING', 'PROCESSING'] }, createdAt: { lt: stuckBefore } } }),
      this.prisma.incident.count({ where: { status: { not: 'RESOLVED' } } }),
    ]);
    const by = Object.fromEntries(audio.map((a) => [a.status, a._count._all]));
    return {
      users: { total: users, last24h: newUsers, suspended },
      posts: { total: posts, last24h: newPosts, hidden },
      reports: { open, overdue, critical },
      appeals: { open: appeals },
      audio: { uploading: by.UPLOADING ?? 0, processing: by.PROCESSING ?? 0, ready: by.READY ?? 0, failed: by.FAILED ?? 0, stuck },
      incidents: { open: incidents },
      generatedAt: now,
    };
  }

  /** Series diarias de los últimos `days` días (máx. 90): altas, publicaciones, respuestas y escuchas. */
  async metrics(days?: number) {
    const n = Math.min(Math.max(Math.floor(Number(days) || 30), 1), 90);
    const from = new Date(Date.now() - (n - 1) * DAY);
    from.setUTCHours(0, 0, 0, 0);
    const series = async (table: string, col = 'createdAt') => {
      const rows = await this.prisma.$queryRawUnsafe<{ d: Date; c: bigint }[]>(
        `SELECT date_trunc('day', "${col}") AS d, count(*)::bigint AS c FROM "${table}" WHERE "${col}" >= $1 GROUP BY 1`, from);
      return new Map(rows.map((r) => [r.d.toISOString().slice(0, 10), num(r.c)]));
    };
    const [users, posts, replies, listens] = await Promise.all([series('User'), series('Post'), series('Reply'), series('ListenSession')]);
    const out: { date: string; users: number; posts: number; replies: number; listens: number }[] = [];
    for (let i = 0; i < n; i++) {
      const date = new Date(from.getTime() + i * DAY).toISOString().slice(0, 10);
      out.push({ date, users: users.get(date) ?? 0, posts: posts.get(date) ?? 0, replies: replies.get(date) ?? 0, listens: listens.get(date) ?? 0 });
    }
    const sum = (k: 'users' | 'posts' | 'replies' | 'listens') => out.reduce((a, r) => a + r[k], 0);
    return { days: n, totals: { users: sum('users'), posts: sum('posts'), replies: sum('replies'), listens: sum('listens') }, series: out };
  }

  // ───────────── usuarios (F12.03) ─────────────
  async users(q: { q?: string; role?: Role; suspended?: boolean; cursor?: string; limit?: number }) {
    const take = clampLimit(q.limit);
    const term = q.q?.trim().toLowerCase();
    const rows = await this.prisma.user.findMany({
      where: {
        ...(term ? { OR: [{ username: { contains: term } }, { email: { contains: term } }] } : {}),
        ...(q.role ? { role: q.role } : {}),
        ...(q.suspended ? { suspendedAt: { not: null } } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      select: { id: true, username: true, email: true, role: true, createdAt: true, suspendedAt: true, bannedAt: true, deletedAt: true, emailVerified: true, mfaEnabledAt: true },
    });
    return { items: rows.slice(0, take), nextCursor: rows.length > take ? rows[take - 1].id : null };
  }

  async user(id: string) {
    const u = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, username: true, email: true, displayName: true, role: true, createdAt: true, suspendedAt: true, suspendedUntil: true, suspensionReason: true, bannedAt: true, deletedAt: true, emailVerified: true, isPrivate: true, mfaEnabledAt: true },
    });
    if (!u) throw new NotFoundException('Usuario no encontrado');
    const [posts, replies, reportsAgainst, reportsMade, sanctions, bytes] = await Promise.all([
      this.prisma.post.count({ where: { authorId: id, deletedAt: null } }),
      this.prisma.reply.count({ where: { authorId: id, deletedAt: null } }),
      this.prisma.report.count({ where: { targetOwnerId: id } }),
      this.prisma.report.count({ where: { reporterId: id } }),
      this.prisma.sanction.count({ where: { userId: id } }),
      this.prisma.audioAsset.aggregate({ where: { ownerId: id }, _sum: { sizeBytes: true } }),
    ]);
    return { ...u, counts: { posts, replies, reportsAgainst, reportsMade, sanctions }, storageBytes: num(bytes._sum.sizeBytes) };
  }

  /** Cambiar roles es lo más delicado: solo SUPERADMIN, nunca el propio, y deja registro. */
  async setRole(actor: Actor, userId: string, role: Role) {
    if (actor.role !== 'SUPERADMIN') throw new ForbiddenException('Solo un superadministrador cambia roles');
    if (actor.id === userId) throw new ForbiddenException('No puedes cambiar tu propio rol');
    const u = await this.prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
    if (!u) throw new NotFoundException('Usuario no encontrado');
    if (u.role === role) return { id: userId, role };
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { role, ...(role === 'USER' ? { mfaSecret: null, mfaEnabledAt: null, mfaLastStep: null } : {}) } }),
      // Las sesiones abiertas llevan el rol anterior en el token: se cierran para que el cambio rija ya.
      this.prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    await this.audit(actor.id, 'ROLE_SET', { type: 'USER', id: userId }, { from: u.role, to: role });
    return { id: userId, role };
  }

  // ───────────── publicaciones (F12.04) ─────────────
  async posts(q: { q?: string; state?: 'visible' | 'hidden' | 'removed'; authorId?: string; cursor?: string; limit?: number }) {
    const take = clampLimit(q.limit);
    const state = q.state === 'hidden' ? { hiddenAt: { not: null }, deletedAt: null } : q.state === 'removed' ? { deletedAt: { not: null } } : q.state === 'visible' ? { hiddenAt: null, deletedAt: null } : {};
    const term = q.q?.trim();
    const rows = await this.prisma.post.findMany({
      where: { ...state, ...(q.authorId ? { authorId: q.authorId } : {}), ...(term ? { OR: [{ title: { contains: term, mode: 'insensitive' } }, { description: { contains: term, mode: 'insensitive' } }] } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      select: { id: true, title: true, authorId: true, audience: true, status: true, durationMs: true, createdAt: true, hiddenAt: true, deletedAt: true, author: { select: { username: true } } },
    });
    return { items: rows.slice(0, take).map(({ author, ...p }) => ({ ...p, author: author.username })), nextCursor: rows.length > take ? rows[take - 1].id : null };
  }

  async postAction(actor: Actor, id: string, action: 'hide' | 'unhide' | 'remove' | 'restore', note?: string) {
    const p = await this.prisma.post.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Publicación no encontrada');
    const now = new Date();
    const data: Prisma.PostUpdateInput = action === 'hide' ? { hiddenAt: now } : action === 'unhide' ? { hiddenAt: null } : action === 'remove' ? { deletedAt: now } : { deletedAt: null, hiddenAt: null };
    await this.prisma.post.update({ where: { id }, data });
    await this.audit(actor.id, `POST_${action.toUpperCase()}`, { type: 'POST', id }, note ? { note } : undefined);
    return { id, hidden: action === 'hide' ? true : action === 'unhide' || action === 'restore' ? false : !!p.hiddenAt, removed: action === 'remove' ? true : action === 'restore' ? false : !!p.deletedAt };
  }

  // ───────────── almacenamiento y audio (F12.08, F12.09) ─────────────
  async storage() {
    const [byPurpose, total, top] = await Promise.all([
      this.prisma.audioAsset.groupBy({ by: ['purpose'], where: { status: 'READY' }, _sum: { sizeBytes: true }, _count: { _all: true } }),
      this.prisma.audioAsset.aggregate({ _sum: { sizeBytes: true }, _count: { _all: true } }),
      this.prisma.audioAsset.groupBy({ by: ['ownerId'], where: { sizeBytes: { not: null } }, _sum: { sizeBytes: true }, _count: { _all: true }, orderBy: { _sum: { sizeBytes: 'desc' } }, take: 10 }),
    ]);
    const names = await this.prisma.user.findMany({ where: { id: { in: top.map((t) => t.ownerId) } }, select: { id: true, username: true } });
    const name = new Map(names.map((n) => [n.id, n.username]));
    return {
      totalBytes: num(total._sum.sizeBytes), assets: total._count._all,
      byPurpose: byPurpose.map((b) => ({ purpose: b.purpose, bytes: num(b._sum.sizeBytes), assets: b._count._all })),
      topOwners: top.map((t) => ({ userId: t.ownerId, username: name.get(t.ownerId) ?? null, bytes: num(t._sum.sizeBytes), assets: t._count._all })),
    };
  }

  async audio() {
    const stuckBefore = new Date(Date.now() - STUCK_AFTER_MS);
    const [counts, failed, stuck] = await Promise.all([
      this.prisma.audioAsset.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.audioAsset.findMany({ where: { status: 'FAILED' }, orderBy: { createdAt: 'desc' }, take: 50, select: { id: true, ownerId: true, purpose: true, error: true, createdAt: true } }),
      this.prisma.audioAsset.findMany({ where: { status: { in: ['UPLOADING', 'PROCESSING'] }, createdAt: { lt: stuckBefore } }, orderBy: { createdAt: 'asc' }, take: 50, select: { id: true, ownerId: true, purpose: true, status: true, createdAt: true } }),
    ]);
    return { counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])), stuckAfterMinutes: STUCK_AFTER_MS / 60_000, failed, stuck };
  }

  // ───────────── funcionalidades (F12.10) ─────────────
  async flags() { return { items: await this.prisma.featureFlag.findMany({ orderBy: { key: 'asc' } }) }; }

  async setFlag(actor: Actor, key: string, dto: { enabled: boolean; value?: string; note?: string }) {
    const data = { enabled: dto.enabled, value: dto.value ?? null, note: dto.note ?? null, updatedById: actor.id };
    const f = await this.prisma.featureFlag.upsert({ where: { key }, create: { key, ...data }, update: data });
    await this.audit(actor.id, 'FLAG_SET', { type: 'FLAG', id: key }, { enabled: dto.enabled, value: dto.value ?? null });
    return f;
  }

  async deleteFlag(actor: Actor, key: string) {
    const res = await this.prisma.featureFlag.deleteMany({ where: { key } });
    if (!res.count) throw new NotFoundException('Esa funcionalidad no existe');
    await this.audit(actor.id, 'FLAG_DELETE', { type: 'FLAG', id: key });
  }

  /** Lo que lee la app al arrancar (público): nunca expone notas ni quién lo cambió. */
  async publicConfig() {
    const rows = await this.prisma.featureFlag.findMany();
    return { flags: Object.fromEntries(rows.map((f) => [f.key, { enabled: f.enabled, ...(f.value !== null ? { value: f.value } : {}) }])) };
  }

  // ───────────── incidencias (F12.12) ─────────────
  async incidents(status?: IncidentStatus) {
    return { items: await this.prisma.incident.findMany({ where: status ? { status } : {}, orderBy: [{ status: 'asc' }, { createdAt: 'desc' }], take: 100 }) };
  }

  async createIncident(actor: Actor, dto: { title: string; description?: string; severity: IncidentSeverity }) {
    const i = await this.prisma.incident.create({
      data: { title: dto.title.trim(), description: dto.description?.trim() || null, severity: dto.severity, createdById: actor.id, timeline: [{ at: new Date().toISOString(), by: actor.id, text: 'Incidencia abierta' }] },
    });
    await this.audit(actor.id, 'INCIDENT_OPEN', { type: 'INCIDENT', id: i.id }, { severity: dto.severity });
    return i;
  }

  async updateIncident(actor: Actor, id: string, dto: { status?: IncidentStatus; severity?: IncidentSeverity; note?: string }) {
    const i = await this.prisma.incident.findUnique({ where: { id } });
    if (!i) throw new NotFoundException('Incidencia no encontrada');
    if (i.status === 'RESOLVED' && dto.status && dto.status !== 'RESOLVED') throw new ConflictException('Una incidencia resuelta no se reabre: abre otra');
    const entries: string[] = [];
    if (dto.status && dto.status !== i.status) entries.push(`Estado: ${i.status} → ${dto.status}`);
    if (dto.severity && dto.severity !== i.severity) entries.push(`Severidad: ${i.severity} → ${dto.severity}`);
    if (dto.note?.trim()) entries.push(dto.note.trim());
    const at = new Date().toISOString();
    const out = await this.prisma.incident.update({
      where: { id },
      data: {
        ...(dto.status ? { status: dto.status } : {}), ...(dto.severity ? { severity: dto.severity } : {}),
        ...(dto.status === 'RESOLVED' && i.status !== 'RESOLVED' ? { resolvedAt: new Date() } : {}),
        timeline: [...(i.timeline as unknown as object[]), ...entries.map((text) => ({ at, by: actor.id, text }))] as Prisma.InputJsonValue,
      },
    });
    await this.audit(actor.id, 'INCIDENT_UPDATE', { type: 'INCIDENT', id }, { status: dto.status ?? null });
    return out;
  }
}

export { RANK };

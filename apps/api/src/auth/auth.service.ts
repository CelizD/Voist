import {
  ConflictException, ForbiddenException, Injectable, UnauthorizedException, BadRequestException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthProvider, Role, TokenType, User } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'crypto';
import { MailService } from '../mail/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { assertOldEnough } from './age';
import { liftIfExpired, suspendedError } from '../moderation/suspension';
import { PrismaService } from '../prisma/prisma.service';
import { LoginDto, RegisterDto } from './dto/auth.dto';
import { OidcClaims } from './oidc.verifier';

const REFRESH_TTL_MS = 30 * 24 * 3600 * 1000;
const VERIFY_TTL_MS = 24 * 3600 * 1000;
const RESET_TTL_MS = 3600 * 1000;

export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const newToken = () => randomBytes(48).toString('base64url');

/** `mfa`: el personal ya confirmó su segundo factor en esta sesión (F12.01). */
export interface JwtPayload { sub: string; role: Role; mfa?: boolean }

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly mail: MailService,
    private readonly notifications: NotificationsService,
  ) {}

  async register(dto: RegisterDto) {
    const email = dto.email.toLowerCase();
    const birthDate = assertOldEnough(dto.birthDate);
    const exists = await this.prisma.user.findFirst({
      where: { OR: [{ email }, { username: dto.username }] },
      select: { id: true },
    });
    if (exists) throw new ConflictException('Correo o nombre de usuario no disponible');
    const user = await this.prisma.user.create({
      data: {
        email,
        username: dto.username,
        passwordHash: await bcrypt.hash(dto.password, 12),
        termsAcceptedAt: new Date(),
        birthDate,
      },
    });
    await this.sendVerification(user);
    return this.issueTokens(user);
  }

  async login(dto: LoginDto) {
    const id = dto.identifier.toLowerCase();
    let found = await this.prisma.user.findFirst({ where: { OR: [{ email: id }, { username: id }] } });
    if (found) found = await liftIfExpired(this.prisma, found);
    // Misma respuesta para usuario inexistente, borrado y contraseña errónea.
    const user = found && (!found.deletedAt || found.suspendedAt) ? found : null;
    const ok = user?.passwordHash ? await bcrypt.compare(dto.password, user.passwordHash) : false;
    if (!user || !ok) throw new UnauthorizedException('Credenciales inválidas');
    // Solo quien acierta la contraseña sabe que está suspendida.
    if (user.suspendedAt) throw suspendedError(user);
    return this.issueTokens(user, dto.deviceId);
  }

  /** Rotación: cada refresh token se usa una vez. Reutilizar uno revocado revoca todas las sesiones. */
  async refresh(refreshToken: string) {
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: sha256(refreshToken) },
      include: { user: true },
    });
    if (!stored) throw new UnauthorizedException('Token inválido');
    if (stored.revokedAt) {
      await this.prisma.refreshToken.updateMany({
        where: { userId: stored.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      // Un token ya usado reaparece: alguien lo copió. Se cierran las sesiones y se avisa a la persona (F10.08).
      await this.audit(stored.userId, 'REFRESH_TOKEN_REUSE', { deviceId: stored.deviceId });
      await this.notifications.notifySecurity(stored.userId, 'SESSIONS_REVOKED', String(Date.now()));
      throw new UnauthorizedException('Token reutilizado: sesiones cerradas');
    }
    if (stored.expiresAt < new Date() || stored.user.deletedAt) {
      throw new UnauthorizedException('Token expirado');
    }
    await this.prisma.refreshToken.update({ where: { id: stored.id }, data: { revokedAt: new Date() } });
    return this.issueTokens(stored.user, stored.deviceId ?? undefined);
  }

  async logout(refreshToken: string) {
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash: sha256(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async logoutAll(userId: string) {
    const closed = await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (closed.count) await this.audit(userId, 'SESSIONS_CLOSED_ALL', { count: String(closed.count) });
  }

  listSessions(userId: string) {
    return this.prisma.refreshToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, deviceId: true, createdAt: true, expiresAt: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Inicio de sesión con Google/Apple a partir de un id_token ya verificado.
   * - Identidad conocida: inicia sesión.
   * - Correo ya registrado: solo se vincula si el proveedor lo marca como verificado. Si esa cuenta local
   *   nunca verificó su correo, se anula su contraseña y se cierran sus sesiones (evita que quien registró
   *   ese correo antes que su dueño conserve acceso).
   * - Cuenta nueva: exige aceptar términos.
   */
  async socialLogin(provider: AuthProvider, claims: OidcClaims, opts: { acceptTerms?: boolean; birthDate?: string; deviceId?: string }) {
    const known = await this.prisma.authIdentity.findUnique({
      where: { provider_providerUserId: { provider, providerUserId: claims.sub } },
      include: { user: true },
    });
    if (known) {
      const who = await liftIfExpired(this.prisma, known.user);
      if (who.suspendedAt) throw suspendedError(who);
      if (who.deletedAt) throw new UnauthorizedException('Cuenta eliminada');
      return this.issueTokens(who, opts.deviceId);
    }
    if (!claims.email) throw new BadRequestException('El proveedor no entregó un correo');

    // Una cuenta suspendida no se puede saltar entrando con otra identidad del mismo correo.
    const banned = await this.prisma.user.findFirst({ where: { email: claims.email, suspendedAt: { not: null } } });
    if (banned) {
      const now = await liftIfExpired(this.prisma, banned);
      if (now.suspendedAt) throw suspendedError(now);
    }
    const existing = await this.prisma.user.findFirst({ where: { email: claims.email, deletedAt: null } });
    if (existing) {
      if (!claims.emailVerified) throw new ConflictException('El correo del proveedor no está verificado');
      if (!existing.emailVerified) {
        await this.prisma.user.update({ where: { id: existing.id }, data: { emailVerified: true, passwordHash: null } });
        await this.logoutAll(existing.id);
      }
      await this.prisma.authIdentity.create({
        data: { userId: existing.id, provider, providerUserId: claims.sub, email: claims.email },
      });
      return this.issueTokens({ ...existing, emailVerified: true }, opts.deviceId);
    }

    if (!opts.acceptTerms) throw new BadRequestException('TERMS_REQUIRED');
    if (!opts.birthDate) throw new BadRequestException('BIRTHDATE_REQUIRED');
    const birthDate = assertOldEnough(opts.birthDate);
    const user = await this.prisma.user.create({
      data: {
        email: claims.email,
        username: await this.freeUsername(claims.email),
        emailVerified: claims.emailVerified,
        termsAcceptedAt: new Date(),
        birthDate,
        identities: { create: { provider, providerUserId: claims.sub, email: claims.email } },
      },
    });
    return this.issueTokens(user, opts.deviceId);
  }

  private async freeUsername(email: string) {
    const base = (email.split('@')[0].toLowerCase().replace(/[^a-z0-9_]/g, '') || 'voist').slice(0, 14).padEnd(3, '0');
    for (let i = 0; i < 10; i++) {
      const candidate = i === 0 ? base : `${base}${Math.floor(1000 + Math.random() * 9000)}`;
      const taken = await this.prisma.user.findFirst({ where: { username: candidate }, select: { id: true } });
      if (!taken) return candidate;
    }
    return `${base}${randomBytes(3).toString('hex')}`.slice(0, 20);
  }

  /** Usuario de la sesión actual (la app lo usa para restaurar la sesión al abrir). */
  async me(userId: string) {
    const user = await this.prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
    if (!user) throw new UnauthorizedException();
    return { id: user.id, username: user.username, role: user.role, emailVerified: user.emailVerified };
  }

  async verifyEmail(token: string) {
    const rec = await this.consumeToken(token, TokenType.EMAIL_VERIFY);
    await this.prisma.user.update({ where: { id: rec.userId }, data: { emailVerified: true } });
  }

  async forgotPassword(email: string) {
    const user = await this.prisma.user.findFirst({ where: { email: email.toLowerCase(), deletedAt: null } });
    // Respuesta idéntica exista o no la cuenta, para no filtrar usuarios.
    if (!user) return;
    const token = await this.createToken(user.id, TokenType.PASSWORD_RESET, RESET_TTL_MS);
    await this.mail.sendPasswordReset(user.email, token);
  }

  /**
   * F11.07: operaciones sensibles de la propia cuenta quedan en `AuditLog` (sin contraseñas ni tokens).
   * Un fallo al registrar no debe impedir la operación de la persona.
   */
  private async audit(userId: string, action: string, meta?: Record<string, string | null>) {
    try {
      await this.prisma.auditLog.create({ data: { actorId: userId, action, targetType: 'USER', targetId: userId, meta } });
    } catch { /* se ignora */ }
  }

  async resetPassword(token: string, newPassword: string) {
    const rec = await this.consumeToken(token, TokenType.PASSWORD_RESET);
    await this.prisma.user.update({
      where: { id: rec.userId },
      data: { passwordHash: await bcrypt.hash(newPassword, 12) },
    });
    await this.logoutAll(rec.userId);
    await this.audit(rec.userId, 'PASSWORD_RESET');
    await this.notifications.notifySecurity(rec.userId, 'PASSWORD_RESET', String(Date.now()));
  }

  /** F02.09: desactivación y eliminación (borrado lógico) de la cuenta. */
  async deleteAccount(userId: string) {
    await this.prisma.user.update({ where: { id: userId }, data: { deletedAt: new Date() } });
    await this.logoutAll(userId);
    await this.audit(userId, 'ACCOUNT_DELETED');
  }

  private async sendVerification(user: User) {
    const token = await this.createToken(user.id, TokenType.EMAIL_VERIFY, VERIFY_TTL_MS);
    await this.mail.sendVerification(user.email, token);
  }

  private async createToken(userId: string, type: TokenType, ttlMs: number) {
    const token = newToken();
    await this.prisma.verificationToken.create({
      data: { userId, type, tokenHash: sha256(token), expiresAt: new Date(Date.now() + ttlMs) },
    });
    return token;
  }

  private async consumeToken(token: string, type: TokenType) {
    const rec = await this.prisma.verificationToken.findUnique({ where: { tokenHash: sha256(token) } });
    if (!rec || rec.type !== type || rec.usedAt || rec.expiresAt < new Date()) {
      throw new BadRequestException('Token inválido o expirado');
    }
    await this.prisma.verificationToken.update({ where: { id: rec.id }, data: { usedAt: new Date() } });
    return rec;
  }

  private async issueTokens(user: User, deviceId?: string) {
    // F10.08: un inicio de sesión desde un dispositivo que esta cuenta no había usado avisa a la persona.
    // El primer dispositivo conocido de la cuenta (p. ej. tras registrarse) y los inicios sin `deviceId` no avisan.
    if (deviceId) {
      const [any, seen] = await Promise.all([
        this.prisma.refreshToken.count({ where: { userId: user.id, deviceId: { not: null } } }),
        this.prisma.refreshToken.count({ where: { userId: user.id, deviceId } }),
      ]);
      if (any > 0 && seen === 0) await this.notifications.notifySecurity(user.id, 'NEW_LOGIN', deviceId);
    }
    const payload: JwtPayload = { sub: user.id, role: user.role };
    const refreshToken = newToken();
    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: sha256(refreshToken),
        deviceId,
        expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
      },
    });
    return {
      accessToken: await this.jwt.signAsync(payload),
      refreshToken,
      user: { id: user.id, username: user.username, role: user.role, emailVerified: user.emailVerified },
    };
  }
}

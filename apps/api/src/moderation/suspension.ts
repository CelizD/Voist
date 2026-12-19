import { ForbiddenException } from '@nestjs/common';
import { PrismaClient, User } from '@prisma/client';

/**
 * Una suspensión temporal se levanta sola al vencer. Se aplica al iniciar sesión (para que nadie espere
 * al barrido) y en el barrido periódico de `ModerationService`. Las bajas permanentes (`bannedAt`) no vencen.
 */
export async function liftIfExpired<U extends Pick<User, 'id' | 'suspendedAt' | 'suspendedUntil' | 'bannedAt'>>(prisma: PrismaClient, user: U, now = new Date()): Promise<U> {
  if (!user.suspendedAt || user.bannedAt || !user.suspendedUntil || user.suspendedUntil > now) return user;
  const done = await prisma.user.updateMany({
    where: { id: user.id, suspendedAt: { not: null }, bannedAt: null, suspendedUntil: { lte: now } },
    data: { suspendedAt: null, suspensionReason: null, suspendedUntil: null, deletedAt: null },
  });
  return done.count ? ({ ...user, suspendedAt: null, suspendedUntil: null, deletedAt: null } as U) : user;
}

/** 403 con lo que la app necesita para explicarlo y ofrecer apelar: si es definitiva y hasta cuándo dura. */
export function suspendedError(user: Pick<User, 'bannedAt' | 'suspendedUntil'>) {
  return new ForbiddenException({
    code: 'ACCOUNT_SUSPENDED',
    message: user.bannedAt ? 'Tu cuenta fue dada de baja por incumplir las normas de la comunidad' : 'Tu cuenta está suspendida por incumplir las normas de la comunidad',
    banned: !!user.bannedAt,
    until: user.suspendedUntil ?? null,
  });
}

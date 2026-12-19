import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { AuthService, sha256 } from './auth.service';

const mkUser = (over = {}) => ({
  id: 'u1', email: 'a@b.com', username: 'ana', passwordHash: bcrypt.hashSync('secreto123', 4),
  role: 'USER', emailVerified: false, deletedAt: null, ...over,
});

function setup() {
  const prisma: any = {
    user: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
    refreshToken: {
      create: jest.fn(), findUnique: jest.fn(), update: jest.fn(),
      updateMany: jest.fn(), findMany: jest.fn(),
    },
    verificationToken: { create: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  };
  const mail: any = { sendVerification: jest.fn(), sendPasswordReset: jest.fn() };
  const jwt = new JwtService({ secret: 'test' });
  return { prisma, mail, svc: new AuthService(prisma, jwt, mail, { notifySecurity: jest.fn().mockResolvedValue(undefined) } as any) };
}

describe('AuthService', () => {
  it('registra, guarda hash de contraseña y envía verificación', async () => {
    const { prisma, mail, svc } = setup();
    prisma.user.findFirst.mockResolvedValue(null);
    prisma.user.create.mockImplementation(async ({ data }: any) => mkUser(data));
    const res = await svc.register({ email: 'A@B.com', username: 'ana', password: 'secreto123', acceptTerms: true, birthDate: '1990-05-17' });
    const data = prisma.user.create.mock.calls[0][0].data;
    expect(data.email).toBe('a@b.com');
    expect(data.passwordHash).not.toBe('secreto123');
    expect(data.termsAcceptedAt).toBeInstanceOf(Date);
    expect(mail.sendVerification).toHaveBeenCalled();
    expect(res.accessToken && res.refreshToken).toBeTruthy();
  });

  it('rechaza registro duplicado', async () => {
    const { prisma, svc } = setup();
    prisma.user.findFirst.mockResolvedValue({ id: 'x' });
    await expect(svc.register({ email: 'a@b.com', username: 'ana', password: 'secreto123', acceptTerms: true, birthDate: '1990-05-17' }))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('login correcto e incorrecto', async () => {
    const { prisma, svc } = setup();
    prisma.user.findFirst.mockResolvedValue(mkUser());
    await expect(svc.login({ identifier: 'ana', password: 'secreto123' })).resolves.toHaveProperty('accessToken');
    await expect(svc.login({ identifier: 'ana', password: 'mala' })).rejects.toBeInstanceOf(UnauthorizedException);
    prisma.user.findFirst.mockResolvedValue(null);
    await expect(svc.login({ identifier: 'nadie', password: 'x' })).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refresh rota el token y revoca el anterior', async () => {
    const { prisma, svc } = setup();
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'r1', userId: 'u1', revokedAt: null, expiresAt: new Date(Date.now() + 1e6), user: mkUser(),
    });
    const res = await svc.refresh('old-token');
    expect(prisma.refreshToken.findUnique.mock.calls[0][0].where.tokenHash).toBe(sha256('old-token'));
    expect(prisma.refreshToken.update).toHaveBeenCalledWith({ where: { id: 'r1' }, data: { revokedAt: expect.any(Date) } });
    expect(res.refreshToken).not.toBe('old-token');
  });

  it('reutilizar un refresh revocado cierra todas las sesiones', async () => {
    const { prisma, svc } = setup();
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'r1', userId: 'u1', revokedAt: new Date(), expiresAt: new Date(Date.now() + 1e6), user: mkUser(),
    });
    await expect(svc.refresh('stolen')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', revokedAt: null }, data: { revokedAt: expect.any(Date) },
    });
  });

  it('tokens de verificación son de un solo uso y de su tipo', async () => {
    const { prisma, svc } = setup();
    prisma.verificationToken.findUnique.mockResolvedValue({
      id: 't1', userId: 'u1', type: 'PASSWORD_RESET', usedAt: null, expiresAt: new Date(Date.now() + 1e6),
    });
    await expect(svc.verifyEmail('tok')).rejects.toThrow('Token inválido o expirado');
    prisma.verificationToken.findUnique.mockResolvedValue({
      id: 't1', userId: 'u1', type: 'EMAIL_VERIFY', usedAt: new Date(), expiresAt: new Date(Date.now() + 1e6),
    });
    await expect(svc.verifyEmail('tok')).rejects.toThrow('Token inválido o expirado');
  });

  it('forgot-password no revela si la cuenta existe', async () => {
    const { prisma, mail, svc } = setup();
    prisma.user.findFirst.mockResolvedValue(null);
    await expect(svc.forgotPassword('no@existe.com')).resolves.toBeUndefined();
    expect(mail.sendPasswordReset).not.toHaveBeenCalled();
  });
});

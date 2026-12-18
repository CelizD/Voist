import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from './auth.guard';

const ctx = (role: string, required: string[]) => ({
  getHandler: () => ({}),
  switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
  required,
}) as unknown as ExecutionContext;

describe('RolesGuard', () => {
  const mk = (required: string[]) => new RolesGuard({ get: () => required } as unknown as Reflector);
  it('permite rol igual o superior', () => {
    expect(mk(['MODERATOR']).canActivate(ctx('ADMIN', []))).toBe(true);
    expect(mk(['MODERATOR']).canActivate(ctx('MODERATOR', []))).toBe(true);
  });
  it('bloquea rol inferior', () => {
    expect(mk(['ADMIN']).canActivate(ctx('USER', []))).toBe(false);
  });
});

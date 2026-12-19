import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Roles, RolesGuard } from './auth.guard';

const ctx = (role: string, required: string[]) => ({
  getHandler: () => ({}),
  getClass: () => ({}),
  switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
  required,
}) as unknown as ExecutionContext;

describe('RolesGuard', () => {
  const prev = process.env.ADMIN_MFA;
  beforeAll(() => { process.env.ADMIN_MFA = 'off'; });
  afterAll(() => { if (prev === undefined) delete process.env.ADMIN_MFA; else process.env.ADMIN_MFA = prev; });

  it('con el segundo factor exigido, el personal sin él recibe MFA_REQUIRED', () => {
    process.env.ADMIN_MFA = 'on';
    try {
      const g = new RolesGuard({ getAllAndOverride: () => ['MODERATOR'] } as unknown as Reflector);
      expect(() => g.canActivate(ctx('ADMIN', ['MODERATOR']))).toThrow(/segundo factor/);
      const withMfa = { getHandler: () => ({}), getClass: () => ({}), switchToHttp: () => ({ getRequest: () => ({ user: { role: 'ADMIN', mfa: true } }) }) } as unknown as ExecutionContext;
      expect(g.canActivate(withMfa)).toBe(true);
    } finally { process.env.ADMIN_MFA = 'off'; }
  });

  const mk = (required: string[]) => new RolesGuard({ getAllAndOverride: () => required } as unknown as Reflector);
  it('permite rol igual o superior', () => {
    expect(mk(['MODERATOR']).canActivate(ctx('ADMIN', []))).toBe(true);
    expect(mk(['MODERATOR']).canActivate(ctx('MODERATOR', []))).toBe(true);
  });
  it('bloquea rol inferior', () => {
    expect(mk(['ADMIN']).canActivate(ctx('USER', []))).toBe(false);
  });
  it('lee el rol de la clase y el del método manda sobre él (con un Reflector real)', () => {
    @Roles('MODERATOR')
    class C {
      open() {}
      @Roles('ADMIN')
      strict() {}
    }
    const guard = new RolesGuard(new Reflector());
    const call = (role: string, method: 'open' | 'strict') => guard.canActivate({
      getHandler: () => C.prototype[method], getClass: () => C,
      switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
    } as unknown as ExecutionContext);
    expect(call('USER', 'open')).toBe(false); // antes de este arreglo el rol de clase se ignoraba
    expect(call('MODERATOR', 'open')).toBe(true);
    expect(call('MODERATOR', 'strict')).toBe(false);
    expect(call('ADMIN', 'strict')).toBe(true);
  });
});

import { assertSafeConfig, configProblems } from './secrets';
import { RequireHttpsMiddleware, SecurityHeadersMiddleware } from './security.middleware';

const good = {
  NODE_ENV: 'production', JWT_SECRET: 'q7Zk3vN9xLw2Rt8YbHc5MfJ1dGs6PaUe0VoXiTnCyBA=', DATABASE_URL: 'postgresql://app:Zr7pLm2QxVb9@db.internal:5432/voist',
  S3_ACCESS_KEY: 'AKIAREALKEYHERE', S3_SECRET_KEY: 'k3nR8vQp1ZxLw7YtBcH5mFjD', FORCE_HTTPS: '1',
} as NodeJS.ProcessEnv;

describe('gestión de secretos (F11.06)', () => {
  it('una configuración real de producción pasa', () => {
    expect(configProblems(good)).toEqual([]);
    expect(() => assertSafeConfig(good)).not.toThrow();
  });

  it.each([
    ['JWT corto', { JWT_SECRET: 'corto' }, /JWT_SECRET debe tener/],
    ['JWT de ejemplo', { JWT_SECRET: 'cambia-esto-por-un-secreto-largo-y-aleatorio-123' }, /valor de ejemplo/],
    ['BD con la contraseña de desarrollo', { DATABASE_URL: 'postgresql://voist:voist@db:5432/voist' }, /contraseña de desarrollo/],
    ['S3 con claves de desarrollo', { S3_SECRET_KEY: 'voist-secret' }, /S3_ACCESS_KEY/],
    ['panel sin segundo factor', { ADMIN_MFA: 'off' }, /ADMIN_MFA/],
    ['sin HTTPS forzado', { FORCE_HTTPS: '0' }, /FORCE_HTTPS/],
  ])('rechaza %s', (_n, patch, re) => {
    expect(() => assertSafeConfig({ ...good, ...patch })).toThrow(re);
  });

  it('fuera de producción no estorba al desarrollo', () => {
    expect(() => assertSafeConfig({ NODE_ENV: 'development', JWT_SECRET: 'x' })).not.toThrow();
    expect(() => assertSafeConfig({ JWT_SECRET: 'x' })).not.toThrow();
  });

  it('lista todos los problemas juntos', () => {
    expect(() => assertSafeConfig({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET[\s\S]*DATABASE_URL[\s\S]*FORCE_HTTPS/);
  });
});

describe('cifrado en tránsito (F11.02)', () => {
  const run = (headers: Record<string, string>, path = '/v1/posts', force = '1') => {
    process.env.FORCE_HTTPS = force;
    let status = 0;
    let nextCalled = false;
    new RequireHttpsMiddleware().use({ headers, protocol: 'http', path }, { status: (c: number) => { status = c; return { json: () => undefined }; }, setHeader: () => undefined, removeHeader: () => undefined }, () => { nextCalled = true; });
    return { status, nextCalled };
  };
  afterEach(() => { delete process.env.FORCE_HTTPS; });

  it('con FORCE_HTTPS rechaza el HTTP plano y deja pasar HTTPS (también con varios proxies)', () => {
    expect(run({})).toEqual({ status: 426, nextCalled: false });
    expect(run({ 'x-forwarded-proto': 'http' })).toEqual({ status: 426, nextCalled: false });
    expect(run({ 'x-forwarded-proto': 'https' }).nextCalled).toBe(true);
    expect(run({ 'x-forwarded-proto': 'https, http' }).nextCalled).toBe(true);
  });

  it('la salud queda exenta y sin FORCE_HTTPS todo pasa', () => {
    expect(run({}, '/v1/health').nextCalled).toBe(true);
    expect(run({}, '/health/ready').nextCalled).toBe(true);
    expect(run({}, '/v1/healthy-posts').nextCalled).toBe(false);
    expect(run({}, '/v1/posts', '0').nextCalled).toBe(true);
  });

  it('pone las cabeceras de seguridad', () => {
    const h: Record<string, string> = {};
    new SecurityHeadersMiddleware().use({ headers: {}, path: '/' }, { setHeader: (k: string, v: string) => { h[k] = v; }, removeHeader: () => undefined, status: () => ({ json: () => undefined }) }, () => undefined);
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(h['X-Frame-Options']).toBe('DENY');
    expect(h['Strict-Transport-Security']).toContain('max-age=');
    expect(h['Referrer-Policy']).toBe('no-referrer');
  });
});

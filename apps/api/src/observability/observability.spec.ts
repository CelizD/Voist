import { ArgumentsHost, BadRequestException, HttpException } from '@nestjs/common';
import { AllExceptionsFilter } from './all-exceptions.filter';
import { initObservability } from './instrument';
import { RequestIdMiddleware } from './request-id.middleware';
import { scrubEvent } from './scrub';

const hostFor = (req: any) => {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn(), headersSent: false };
  return {
    host: { switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }), getType: () => 'http' } as unknown as ArgumentsHost,
    res,
  };
};

describe('scrubEvent', () => {
  it('quita credenciales, cuerpo, query, cookies y datos personales', () => {
    const e = scrubEvent({
      request: {
        url: 'https://api/v1/auth/verify-email?token=SECRETO', query_string: 'token=SECRETO', data: { password: 'x' },
        cookies: { a: 'b' }, headers: { Authorization: 'Bearer abc', 'user-agent': 'ua' },
      },
      user: { id: 'u1', email: 'a@b.c', ip_address: '1.2.3.4' },
    });
    const text = JSON.stringify(e);
    expect(text).not.toMatch(/SECRETO|Bearer abc|a@b\.c|1\.2\.3\.4|password/);
    expect(e.request!.headers!['user-agent']).toBe('ua');
    expect(e.request!.url).toBe('https://api/v1/auth/verify-email');
    expect(e.user).toEqual({ id: 'u1' });
  });

  it('tolera eventos sin petición ni usuario', () => {
    expect(scrubEvent({})).toEqual({});
  });
});

describe('RequestIdMiddleware', () => {
  const run = (headers: Record<string, string> = {}, url = '/v1/x?token=SECRETO') => {
    const logs: string[] = [];
    const mw = new RequestIdMiddleware();
    (mw as any).log = { log: (m: string) => logs.push(m) };
    const handlers: Record<string, () => void> = {};
    const res: any = { statusCode: 201, headers: {} as Record<string, string>, setHeader(k: string, v: string) { this.headers[k] = v; }, on: (ev: string, cb: () => void) => { handlers[ev] = cb; } };
    const req: any = { headers, method: 'POST', url, originalUrl: url, user: { sub: 'u1' } };
    const next = jest.fn();
    mw.use(req, res, next);
    handlers.finish();
    return { req, res, logs, next };
  };

  it('genera un id, lo devuelve y deja una línea de acceso sin query', () => {
    const { req, res, logs, next } = run();
    expect(next).toHaveBeenCalled();
    expect(res.headers['x-request-id']).toBe(req.id);
    const line = JSON.parse(logs[0]);
    expect(line).toMatchObject({ id: req.id, method: 'POST', path: '/v1/x', status: 201, user: 'u1' });
    expect(logs[0]).not.toContain('SECRETO');
  });

  it('respeta un id razonable del proxy y descarta uno raro', () => {
    expect(run({ 'x-request-id': 'abc-12345678' }).req.id).toBe('abc-12345678');
    const bad = run({ 'x-request-id': 'x y\nz' }).req.id;
    expect(bad).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('no registra el health check', () => {
    expect(run({}, '/health').logs).toHaveLength(0);
  });
});

describe('AllExceptionsFilter', () => {
  const setup = () => {
    const reporter = { capture: jest.fn() };
    const filter = new AllExceptionsFilter(reporter);
    (filter as any).logger = { error: jest.fn() };
    // La respuesta la da BaseExceptionFilter; aquí solo importa qué se reporta.
    jest.spyOn(Object.getPrototypeOf(AllExceptionsFilter.prototype), 'catch').mockImplementation(() => undefined);
    return { reporter, filter };
  };
  const req = { id: 'rid-12345678', method: 'GET', originalUrl: '/v1/y?token=SECRETO', user: { sub: 'u9' } };

  it('reporta los errores inesperados con el id de la petición y sin la query', () => {
    const { reporter, filter } = setup();
    const err = new Error('boom');
    filter.catch(err, hostFor(req).host);
    expect(reporter.capture).toHaveBeenCalledWith(err, { requestId: 'rid-12345678', userId: 'u9', method: 'GET', path: '/v1/y' });
  });

  it('reporta los 5xx explícitos y no los 4xx', () => {
    const { reporter, filter } = setup();
    filter.catch(new HttpException('x', 503), hostFor(req).host);
    filter.catch(new BadRequestException('x'), hostFor(req).host);
    expect(reporter.capture).toHaveBeenCalledTimes(1);
  });

  it('un fallo del reportero no rompe la respuesta', () => {
    const { reporter, filter } = setup();
    reporter.capture.mockImplementation(() => { throw new Error('sentry caído'); });
    expect(() => filter.catch(new Error('boom'), hostFor(req).host)).not.toThrow();
  });
});

describe('initObservability', () => {
  it('sin configuración no activa nada', async () => {
    const s = initObservability({} as NodeJS.ProcessEnv);
    expect(s).toMatchObject({ sentry: false, otel: false });
    await s.shutdown();
  });

  it('con SENTRY_DSN activa Sentry y con OTEL_EXPORTER_OTLP_ENDPOINT, las trazas', async () => {
    const s = initObservability({ SENTRY_DSN: 'https://k@o0.ingest.sentry.io/1', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:1/' } as any);
    expect(s).toMatchObject({ sentry: true, otel: true });
    await s.shutdown();
  });
});

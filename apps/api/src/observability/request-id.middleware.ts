import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'crypto';

type Req = { headers: Record<string, string | string[] | undefined>; method: string; url: string; originalUrl?: string; id?: string; user?: { sub?: string } };
type Res = { statusCode: number; setHeader(k: string, v: string): void; on(ev: 'finish', cb: () => void): void };

const VALID_ID = /^[A-Za-z0-9._-]{8,64}$/;

/**
 * Da un `x-request-id` a cada petición (respeta el que mande un proxy si es razonable), lo devuelve
 * en la respuesta y deja una línea JSON de acceso. Nunca registra la query string: los enlaces de
 * correo llevan tokens.
 */
@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  private readonly log = new Logger('http');

  use(req: Req, res: Res, next: () => void) {
    const incoming = req.headers['x-request-id'];
    const id = typeof incoming === 'string' && VALID_ID.test(incoming) ? incoming : randomUUID();
    req.id = id;
    res.setHeader('x-request-id', id);
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const path = (req.originalUrl ?? req.url).split('?')[0];
      if (path === '/health' || path === '/v1/health') return;
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      this.log.log(JSON.stringify({
        id, method: req.method, path, status: res.statusCode, ms: Math.round(ms), user: req.user?.sub,
      }));
    });
    next();
  }
}

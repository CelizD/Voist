import { Injectable, NestMiddleware } from '@nestjs/common';
type Req = { headers: Record<string, string | string[] | undefined>; protocol?: string; path: string; originalUrl?: string };
type Res = { setHeader(k: string, v: string): void; removeHeader(k: string): void; status(c: number): { json(b: unknown): void } };
type Next = () => void;

/**
 * Cabeceras de seguridad (F11.02): la API solo sirve JSON y audio autorizado, así que nada debe interpretarse
 * como página ni incrustarse. `/admin`, `/normas` y la web de los correos fijan su propia CSP, que se respeta.
 */
@Injectable()
export class SecurityHeadersMiddleware implements NestMiddleware {
  use(_req: Req, res: Res, next: Next) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), payment=()');
    // Un año de HSTS: el navegador no volverá a intentar HTTP en este dominio.
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.removeHeader('X-Powered-By');
    next();
  }
}

/**
 * Con `FORCE_HTTPS=1` (detrás de un proxy o balanceador que pone `X-Forwarded-Proto`) la API no atiende nada por HTTP
 * plano: los tokens y los audios solo viajan cifrados. La salud queda exenta para que el balanceador la sondee.
 */
@Injectable()
export class RequireHttpsMiddleware implements NestMiddleware {
  use(req: Req, res: Res, next: Next) {
    if (process.env.FORCE_HTTPS !== '1') return next();
    const proto = String(req.headers['x-forwarded-proto'] ?? req.protocol).split(',')[0].trim();
    const path = (req.originalUrl ?? req.path).split('?')[0];
    if (proto === 'https' || /^\/(v1\/)?health(\/|$)/.test(path)) return next();
    res.status(426).json({ statusCode: 426, code: 'HTTPS_REQUIRED', message: 'Usa HTTPS' });
  }
}

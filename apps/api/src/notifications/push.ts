import { Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { importPKCS8, SignJWT } from 'jose';

export interface PushMessage {
  title: string;
  body: string;
  /** Datos que la app usa para abrir la pantalla correcta (solo cadenas). */
  data: Record<string, string>;
  /** Un aviso nuevo con la misma clave sustituye al anterior aún sin ver (no se apilan duplicados en el móvil). */
  collapseKey?: string;
}

/** `failed` = fallo pasajero (se puede reintentar); `rejected` = el proveedor lo rechazó y reintentar no sirve. */
export type PushResult = 'sent' | 'invalid-token' | 'failed' | 'rejected';

const MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 500;
const collapse = (k: string) => createHash('sha1').update(k).digest('hex');

/** Envío a un dispositivo. Sin configuración no se envía nada (queda en el registro). */
export interface PushSender {
  readonly enabled: boolean;
  send(token: string, platform: 'ANDROID' | 'IOS', msg: PushMessage): Promise<PushResult>;
}

export const PUSH_SENDER = 'PUSH_SENDER';

export class NoopPushSender implements PushSender {
  readonly enabled = false;
  async send(): Promise<PushResult> {
    return 'failed';
  }
}

interface ServiceAccount { project_id: string; client_email: string; private_key: string }

/**
 * Firebase Cloud Messaging (HTTP v1) con cuenta de servicio: firma un JWT, lo cambia por un
 * token de acceso (cacheado) y envía. FCM entrega también a iOS si la app tiene la clave APNs
 * subida en Firebase. Las URL se pueden cambiar por entorno (pruebas).
 */
export class FcmPushSender implements PushSender {
  readonly enabled = true;
  private readonly log = new Logger('Push');
  private cached?: { token: string; expiresAt: number };

  constructor(
    private readonly sa: ServiceAccount,
    private readonly tokenUrl = process.env.FCM_TOKEN_URL ?? 'https://oauth2.googleapis.com/token',
    private readonly sendBase = process.env.FCM_SEND_BASE ?? 'https://fcm.googleapis.com',
    private readonly http: typeof fetch = fetch,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  private async accessToken(): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    if (this.cached && this.cached.expiresAt - 60 > now) return this.cached.token;
    const key = await importPKCS8(this.sa.private_key, 'RS256');
    const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(this.sa.client_email)
      .setSubject(this.sa.client_email)
      .setAudience(this.tokenUrl)
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(key);
    const res = await this.http(this.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    });
    if (!res.ok) throw new Error(`FCM auth ${res.status}`);
    const j = (await res.json()) as { access_token: string; expires_in: number };
    this.cached = { token: j.access_token, expiresAt: now + j.expires_in };
    return j.access_token;
  }

  /** F10.12: reintenta los fallos pasajeros (red, 429, 5xx) hasta 3 veces con espera creciente; un token inválido no se reintenta. */
  async send(token: string, platform: 'ANDROID' | 'IOS', msg: PushMessage): Promise<PushResult> {
    let r: PushResult = 'failed';
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      if (attempt > 0) await this.sleep(RETRY_BASE_MS * 2 ** (attempt - 1));
      r = await this.sendOnce(token, platform, msg);
      if (r !== 'failed') return r;
    }
    return r;
  }

  private async sendOnce(token: string, platform: 'ANDROID' | 'IOS', msg: PushMessage): Promise<PushResult> {
    try {
      const access = await this.accessToken();
      const res = await this.http(`${this.sendBase}/v1/projects/${this.sa.project_id}/messages:send`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: {
            token,
            notification: { title: msg.title, body: msg.body },
            data: msg.data,
            // Misma clave de colapso: el aviso nuevo reemplaza al anterior en el móvil en vez de apilarse (FCM la limita a 64 bytes).
            ...(platform === 'ANDROID'
              ? { android: { priority: 'HIGH', ...(msg.collapseKey ? { collapse_key: collapse(msg.collapseKey) } : {}) } }
              : { apns: { headers: { 'apns-priority': '10', ...(msg.collapseKey ? { 'apns-collapse-id': collapse(msg.collapseKey) } : {}) } } }),
          },
        }),
      });
      if (res.ok) return 'sent';
      const text = await res.text();
      // El token ya no sirve (app desinstalada o token viejo): se borra del registro.
      if (res.status === 404 || (res.status === 400 && /INVALID_ARGUMENT|UNREGISTERED/.test(text))) return 'invalid-token';
      this.log.warn(`FCM ${res.status}`);
      // Un error del cliente (400/401/403…) no mejora reintentando; solo 429 y 5xx son pasajeros.
      return res.status === 429 || res.status >= 500 ? 'failed' : 'rejected';
    } catch (e) {
      this.log.warn(`FCM error: ${(e as Error).message}`);
      return 'failed';
    }
  }
}

/** Con `FCM_SERVICE_ACCOUNT_JSON` envía de verdad; sin él, nada (no se inventa un proveedor). */
export function buildPushSenderFromEnv(): PushSender {
  const raw = process.env.FCM_SERVICE_ACCOUNT_JSON;
  if (!raw) return new NoopPushSender();
  try {
    const sa = JSON.parse(raw) as ServiceAccount;
    if (!sa.project_id || !sa.client_email || !sa.private_key) throw new Error('incompleta');
    return new FcmPushSender(sa);
  } catch {
    new Logger('Push').error('FCM_SERVICE_ACCOUNT_JSON no es válida: push desactivado');
    return new NoopPushSender();
  }
}

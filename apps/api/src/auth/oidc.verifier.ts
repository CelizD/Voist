import { createRemoteJWKSet, JWTVerifyGetKey, jwtVerify } from 'jose';

export interface OidcClaims { sub: string; email?: string; emailVerified: boolean }

export interface OidcConfig {
  issuers: string[];
  audiences: string[];
  getKey: JWTVerifyGetKey;
}

/** Verifica firma, emisor, audiencia y expiración de un id_token OIDC. */
export class OidcVerifier {
  constructor(private readonly cfg: OidcConfig) {}

  async verify(idToken: string): Promise<OidcClaims> {
    const { payload } = await jwtVerify(idToken, this.cfg.getKey, {
      issuer: this.cfg.issuers,
      audience: this.cfg.audiences,
    });
    if (!payload.sub) throw new Error('Token sin sub');
    return {
      sub: payload.sub,
      email: typeof payload.email === 'string' ? payload.email.toLowerCase() : undefined,
      // Apple envía email_verified como booleano o como la cadena "true".
      emailVerified: payload.email_verified === true || payload.email_verified === 'true',
    };
  }
}

const list = (v?: string) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** Proveedores configurados por entorno. Sin IDs de cliente el proveedor queda deshabilitado (no se inventa). */
export function buildVerifiersFromEnv(): Partial<Record<'GOOGLE' | 'APPLE', OidcVerifier>> {
  const out: Partial<Record<'GOOGLE' | 'APPLE', OidcVerifier>> = {};
  const google = list(process.env.GOOGLE_CLIENT_IDS);
  if (google.length) {
    out.GOOGLE = new OidcVerifier({
      issuers: ['https://accounts.google.com', 'accounts.google.com'],
      audiences: google,
      getKey: createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs')),
    });
  }
  const apple = list(process.env.APPLE_CLIENT_IDS);
  if (apple.length) {
    out.APPLE = new OidcVerifier({
      issuers: ['https://appleid.apple.com'],
      audiences: apple,
      getKey: createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys')),
    });
  }
  return out;
}

export const OIDC_VERIFIERS = 'OIDC_VERIFIERS';

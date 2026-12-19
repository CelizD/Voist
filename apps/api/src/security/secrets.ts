/**
 * Gestión de secretos (F11.06): ningún secreto vive en el repositorio; llegan por variables de entorno del
 * despliegue. En producción la API se niega a arrancar con valores de ejemplo, claves cortas o el panel sin
 * segundo factor, para que un descuido de configuración no llegue a servir tráfico.
 */
const WEAK = /(cambia-esto|changeme|change-me|secret|password|e2e|ci-secret|example|test)/i;

export function configProblems(env: NodeJS.ProcessEnv): string[] {
  const out: string[] = [];
  const jwt = env.JWT_SECRET ?? '';
  if (jwt.length < 32) out.push('JWT_SECRET debe tener al menos 32 caracteres');
  else if (WEAK.test(jwt)) out.push('JWT_SECRET parece un valor de ejemplo: genera uno aleatorio (openssl rand -base64 48)');
  if (!env.DATABASE_URL) out.push('DATABASE_URL no está definida');
  else if (/\/\/[^:]+:(voist|postgres|password)@/.test(env.DATABASE_URL)) out.push('DATABASE_URL usa la contraseña de desarrollo');
  if (env.S3_ACCESS_KEY === 'voist' || env.S3_SECRET_KEY === 'voist-secret') out.push('S3_ACCESS_KEY/S3_SECRET_KEY son las de desarrollo');
  if (env.ADMIN_MFA === 'off') out.push('ADMIN_MFA=off: el panel exige segundo factor en producción');
  if (env.FORCE_HTTPS !== '1') out.push('FORCE_HTTPS=1 es obligatorio en producción (detrás de un proxy con X-Forwarded-Proto)');
  return out;
}

/** Lanza si la configuración de producción es insegura; en otros entornos no hace nada. */
export function assertSafeConfig(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV !== 'production') return;
  const problems = configProblems(env);
  if (problems.length) throw new Error(`Configuración insegura para producción:\n - ${problems.join('\n - ')}`);
}

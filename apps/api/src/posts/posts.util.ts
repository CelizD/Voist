/** Categorías iniciales: propuesta, editable sin migrar (se guardan como texto). */
export const CATEGORIES = [
  'reflexiones', 'historias', 'musica', 'humor', 'noticias',
  'educacion', 'deportes', 'tecnologia', 'otros',
] as const;

export const MAX_POSTS_PER_DAY = 20; // límite inicial del plan
/** Cuentas recién creadas (F11.04): menos publicaciones al día durante los primeros días, contra spam y bots. */
export const NEW_ACCOUNT_DAYS = 3;
export const MAX_POSTS_PER_DAY_NEW = 5;
export const MAX_ECHO_MS = 120_000; // la reflexión de un Echo dura como una respuesta (2 min)
export const MAX_HASHTAGS = 10;
export const MAX_MENTIONS = 5;

const TAG = /^[\p{L}\p{N}_]{1,30}$/u;

export function normalizeTag(raw: string): string | null {
  const t = raw.trim().replace(/^#/, '').toLowerCase();
  return TAG.test(t) ? t : null;
}

/** Une los hashtags explícitos con los #etiquetas de la descripción; únicos, válidos y con tope. */
export function collectHashtags(explicit: string[] = [], description?: string | null): string[] {
  const fromText = [...(description ?? '').matchAll(/(?:^|\s)#([\p{L}\p{N}_]{1,30})/gu)].map((m) => m[1]);
  const out = new Set<string>();
  for (const raw of [...explicit, ...fromText]) {
    const t = normalizeTag(raw);
    if (t) out.add(t);
  }
  return [...out].slice(0, MAX_HASHTAGS);
}

/** Los @usuarios de la descripción (formato de nombre de usuario de la app), únicos y con tope. */
export function collectMentions(description?: string | null): string[] {
  const out = new Set<string>();
  for (const m of (description ?? '').matchAll(/(?:^|[\s(])@([a-z0-9_]{3,20})(?![a-z0-9_@])/gi)) out.add(m[1].toLowerCase());
  return [...out].slice(0, MAX_MENTIONS);
}

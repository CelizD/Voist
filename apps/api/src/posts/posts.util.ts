/** Categorías iniciales: propuesta, editable sin migrar (se guardan como texto). */
export const CATEGORIES = [
  'reflexiones', 'historias', 'musica', 'humor', 'noticias',
  'educacion', 'deportes', 'tecnologia', 'otros',
] as const;

export const MAX_POSTS_PER_DAY = 20; // límite inicial del plan
export const MAX_HASHTAGS = 10;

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

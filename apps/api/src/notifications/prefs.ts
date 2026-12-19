import { NotificationType } from '@prisma/client';

/** Lo que una persona puede apagar: cada familia de avisos, el push en general y un horario de silencio (solo push). */
export type PrefCategory = 'follows' | 'likes' | 'replies' | 'mentions' | 'messages';

/** Las alertas de seguridad (SECURITY) no pertenecen a ninguna familia: no se pueden apagar. */
export const CATEGORY_OF: Record<Exclude<NotificationType, 'SECURITY'>, PrefCategory> = {
  FOLLOW: 'follows', FOLLOW_REQUEST: 'follows', FOLLOW_ACCEPTED: 'follows',
  LIKE: 'likes', REPLY_LIKE: 'likes',
  REPLY: 'replies',
  MENTION: 'mentions', ECHO: 'mentions',
};

export interface Prefs {
  follows: boolean; likes: boolean; replies: boolean; mentions: boolean; messages: boolean;
  push: boolean;
  /** Minutos desde medianoche (hora local de la persona) en que empieza/acaba el silencio; ambos o ninguno. */
  quietStart: number | null;
  quietEnd: number | null;
  /** Minutos de diferencia de su hora local respecto a UTC (p. ej. España en invierno = 60). */
  utcOffsetMin: number;
}

export const DEFAULT_PREFS: Prefs = {
  follows: true, likes: true, replies: true, mentions: true, messages: true,
  push: true, quietStart: null, quietEnd: null, utcOffsetMin: 0,
};

/** ¿Es ahora hora de silencio? Admite rangos que cruzan la medianoche (22:00-07:00). */
export function inQuietHours(p: Pick<Prefs, 'quietStart' | 'quietEnd' | 'utcOffsetMin'>, now: Date = new Date()): boolean {
  if (p.quietStart == null || p.quietEnd == null || p.quietStart === p.quietEnd) return false;
  const utc = now.getUTCHours() * 60 + now.getUTCMinutes();
  const local = (((utc + p.utcOffsetMin) % 1440) + 1440) % 1440;
  return p.quietStart < p.quietEnd
    ? local >= p.quietStart && local < p.quietEnd
    : local >= p.quietStart || local < p.quietEnd;
}

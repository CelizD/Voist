import { BadRequestException, ForbiddenException } from '@nestjs/common';

/**
 * Edad mínima para tener cuenta (F11.21). El Plan Maestro la deja a definir con asesoría legal por país:
 * mientras tanto sale de `MIN_AGE` (13 por defecto) y la API nunca guarda la fecha de quien no la alcanza.
 */
export const minAge = () => {
  const n = Number(process.env.MIN_AGE);
  return Number.isInteger(n) && n >= 1 && n <= 21 ? n : 13;
};
export const ADULT_AGE = 18;

/** `YYYY-MM-DD` real, en el pasado y de alguien de menos de 120 años; si no, 400. */
export function parseBirthDate(raw: string, now = new Date()): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
  if (!m || !d || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3] || d > now || ageOn(d, now) > 120) {
    throw new BadRequestException('Fecha de nacimiento no válida');
  }
  return d;
}

/** Años cumplidos a esa fecha. */
export function ageOn(birth: Date, now = new Date()): number {
  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  const beforeBirthday = now.getUTCMonth() < birth.getUTCMonth() || (now.getUTCMonth() === birth.getUTCMonth() && now.getUTCDate() < birth.getUTCDate());
  if (beforeBirthday) age--;
  return age;
}

/** Sin fecha conocida (cuentas anteriores a F11) se trata como adulta. */
export const isMinor = (birth: Date | null | undefined, now = new Date()) => !!birth && ageOn(birth, now) < ADULT_AGE;

/** Lanza 403 `UNDERAGE` si no llega a la edad mínima; devuelve la fecha ya validada. */
export function assertOldEnough(raw: string, now = new Date()): Date {
  const birth = parseBirthDate(raw, now);
  if (ageOn(birth, now) < minAge()) {
    throw new ForbiddenException({ code: 'UNDERAGE', message: `Voist es para personas de ${minAge()} años o más`, minAge: minAge() });
  }
  return birth;
}

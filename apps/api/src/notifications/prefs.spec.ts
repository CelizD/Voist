import { inQuietHours } from './prefs';

const at = (h: number, m = 0) => new Date(Date.UTC(2026, 0, 15, h, m));

describe('inQuietHours', () => {
  it('sin horario configurado nunca silencia', () => {
    expect(inQuietHours({ quietStart: null, quietEnd: null, utcOffsetMin: 0 }, at(3))).toBe(false);
    expect(inQuietHours({ quietStart: 60, quietEnd: 60, utcOffsetMin: 0 }, at(1))).toBe(false); // rango vacío
  });
  it('rango dentro del mismo día: incluye el inicio y excluye el fin', () => {
    const p = { quietStart: 13 * 60, quietEnd: 15 * 60, utcOffsetMin: 0 };
    expect(inQuietHours(p, at(12, 59))).toBe(false);
    expect(inQuietHours(p, at(13))).toBe(true);
    expect(inQuietHours(p, at(14, 59))).toBe(true);
    expect(inQuietHours(p, at(15))).toBe(false);
  });
  it('rango que cruza la medianoche', () => {
    const p = { quietStart: 22 * 60, quietEnd: 7 * 60, utcOffsetMin: 0 };
    expect(inQuietHours(p, at(21, 59))).toBe(false);
    expect(inQuietHours(p, at(22))).toBe(true);
    expect(inQuietHours(p, at(2))).toBe(true);
    expect(inQuietHours(p, at(6, 59))).toBe(true);
    expect(inQuietHours(p, at(7))).toBe(false);
  });
  it('usa la hora local de la persona (desfase respecto a UTC)', () => {
    const madridInvierno = { quietStart: 23 * 60, quietEnd: 7 * 60, utcOffsetMin: 60 };
    expect(inQuietHours(madridInvierno, at(22, 30))).toBe(true); // 23:30 allí
    expect(inQuietHours(madridInvierno, at(6, 30))).toBe(false); // 07:30 allí
    const mexico = { quietStart: 23 * 60, quietEnd: 7 * 60, utcOffsetMin: -360 };
    expect(inQuietHours(mexico, at(5))).toBe(true); // 23:00 del día anterior allí
    expect(inQuietHours(mexico, at(14))).toBe(false); // 08:00 allí
  });
});

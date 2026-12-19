import { base32Decode, base32Encode, matchStep, otpauthUrl, seal, stepAt, totp, unseal } from './totp';

// Vector de prueba del RFC 6238 (SHA-1, secreto ASCII «12345678901234567890»).
const RFC = base32Encode(Buffer.from('12345678901234567890'));

describe('TOTP', () => {
  it('coincide con el vector del RFC 6238', () => {
    expect(RFC).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(totp(RFC, stepAt(59_000))).toBe('287082'); // 94287082 con 8 dígitos
    expect(totp(RFC, stepAt(1_111_111_109_000))).toBe('081804');
    expect(totp(RFC, stepAt(2_000_000_000_000))).toBe('279037');
  });

  it('base32 va y vuelve', () => {
    const b = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    expect(base32Decode(base32Encode(b))).toEqual(b);
    expect(() => base32Decode('1!')).toThrow();
  });

  it('acepta el intervalo actual y los vecinos, no más lejos, y solo 6 dígitos', () => {
    const t = 1_111_111_109_000;
    const now = stepAt(t);
    expect(matchStep(RFC, totp(RFC, now), t)).toBe(now);
    expect(matchStep(RFC, totp(RFC, now - 1), t)).toBe(now - 1);
    expect(matchStep(RFC, totp(RFC, now + 1), t)).toBe(now + 1);
    expect(matchStep(RFC, totp(RFC, now - 2), t)).toBeNull();
    expect(matchStep(RFC, 'abcdef', t)).toBeNull();
    expect(matchStep(RFC, '12345', t)).toBeNull();
  });

  it('el secreto se cifra, se recupera y no se puede alterar', () => {
    const sealed = seal(RFC);
    expect(sealed).not.toContain(RFC);
    expect(seal(RFC)).not.toBe(sealed); // IV distinto cada vez
    expect(unseal(sealed)).toBe(RFC);
    const [iv, tag, enc] = sealed.split('.');
    expect(() => unseal([iv, tag, Buffer.from('x' + Buffer.from(enc, 'base64').toString('latin1').slice(1), 'latin1').toString('base64')].join('.'))).toThrow();
  });

  it('el enlace otpauth lleva emisor, secreto y periodo', () => {
    const u = otpauthUrl(RFC, 'ana@test.com');
    expect(u).toContain('otpauth://totp/voist:ana%40test.com');
    expect(u).toContain(`secret=${RFC}`);
    expect(u).toContain('issuer=voist');
  });
});

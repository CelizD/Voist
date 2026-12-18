import { KeyLike, SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { OidcVerifier } from './oidc.verifier';

async function setup() {
  const good = await generateKeyPair('RS256');
  const other = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(good.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const verifier = new OidcVerifier({
    issuers: ['https://issuer.test'], audiences: ['app-1'], getKey: createLocalJWKSet({ keys: [jwk] }),
  });
  const sign = (claims: Record<string, unknown>, opts: { key?: KeyLike; iss?: string; aud?: string; exp?: string } = {}) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(opts.iss ?? 'https://issuer.test').setAudience(opts.aud ?? 'app-1')
      .setSubject('user-123').setIssuedAt().setExpirationTime(opts.exp ?? '5m')
      .sign(opts.key ?? good.privateKey);
  return { verifier, sign, otherKey: other.privateKey };
}

describe('OidcVerifier', () => {
  it('acepta un token válido y normaliza el correo', async () => {
    const { verifier, sign } = await setup();
    await expect(verifier.verify(await sign({ email: 'Ana@Test.com', email_verified: true })))
      .resolves.toEqual({ sub: 'user-123', email: 'ana@test.com', emailVerified: true });
  });
  it('entiende email_verified como cadena (Apple)', async () => {
    const { verifier, sign } = await setup();
    expect((await verifier.verify(await sign({ email: 'a@b.com', email_verified: 'true' }))).emailVerified).toBe(true);
    expect((await verifier.verify(await sign({ email: 'a@b.com' }))).emailVerified).toBe(false);
  });
  it('rechaza firma ajena, audiencia, emisor y token expirado', async () => {
    const { verifier, sign, otherKey } = await setup();
    await expect(verifier.verify(await sign({}, { key: otherKey }))).rejects.toThrow();
    await expect(verifier.verify(await sign({}, { aud: 'otra-app' }))).rejects.toThrow();
    await expect(verifier.verify(await sign({}, { iss: 'https://evil.test' }))).rejects.toThrow();
    await expect(verifier.verify(await sign({}, { exp: '-1m' }))).rejects.toThrow();
    await expect(verifier.verify('no.es.un.jwt')).rejects.toThrow();
  });
});

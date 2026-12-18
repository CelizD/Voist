import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import request from 'supertest';

process.env.JWT_SECRET = 'e2e-secret';
process.env.DISABLE_AUDIO_QUEUE = '1';
process.env.DATABASE_URL ??= 'postgresql://voist:voist@localhost:5432/voist';

// Importar después de fijar el entorno.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { OIDC_VERIFIERS, OidcVerifier } = require('../src/auth/oidc.verifier');

describe('Voist API (e2e, PostgreSQL real)', () => {
  let app: INestApplication;
  const db = new PrismaClient();
  const api = () => request(app.getHttpServer());
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let signGoogle: (claims: Record<string, unknown>, sub?: string, aud?: string) => Promise<string>;

  const register = async (name: string) => {
    const res = await api().post('/v1/auth/register')
      .send({ email: `${name}@test.com`, username: name, password: 'secreto123', acceptTerms: true }).expect(201);
    tokens[name] = res.body.accessToken;
    ids[name] = res.body.user.id;
    return res.body;
  };
  const auth = (name: string) => ({ Authorization: `Bearer ${tokens[name]}` });
  const asset = (ownerId: string, over: Record<string, unknown> = {}) =>
    db.audioAsset.create({
      data: {
        ownerId, purpose: 'POST', status: 'READY', rawKey: 'raw/x', key: `audio/${ownerId}/${Math.random()}.m4a`,
        durationMs: 5000, waveform: [10, 50, 100], ...over,
      } as any,
    });
  const publish = async (as: string, body: Record<string, unknown>) => {
    const a = await asset(ids[as]);
    return api().post('/v1/posts').set(auth(as)).send({ assetId: a.id, ...body });
  };

  beforeAll(async () => {
    await db.$executeRawUnsafe('TRUNCATE "User" CASCADE');
    // Google configurado con una clave local; Apple sin configurar (debe responder 501).
    const keys = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
    const google = new OidcVerifier({
      issuers: ['https://accounts.google.com'], audiences: ['google-client'], getKey: createLocalJWKSet({ keys: [jwk] }),
    });
    signGoogle = (claims, sub = 'g-1', aud = 'google-client') =>
      new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer('https://accounts.google.com')
        .setAudience(aud).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(keys.privateKey);
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OIDC_VERIFIERS).useValue({ GOOGLE: google }).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    await app.init();
    for (const n of ['ana', 'bob', 'cami']) await register(n);
  });

  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  describe('auth', () => {
    it('rotación de refresh y detección de reutilización', async () => {
      const login = await api().post('/v1/auth/login').send({ identifier: 'ana', password: 'secreto123' }).expect(200);
      const r1 = login.body.refreshToken;
      const rotated = await api().post('/v1/auth/refresh').send({ refreshToken: r1 }).expect(200);
      expect(rotated.body.refreshToken).not.toBe(r1);
      await api().post('/v1/auth/refresh').send({ refreshToken: r1 }).expect(401); // reutilizado
      await api().post('/v1/auth/refresh').send({ refreshToken: rotated.body.refreshToken }).expect(401); // sesiones cerradas
    });
    it('rechaza credenciales inválidas y rutas sin token', async () => {
      await api().post('/v1/auth/login').send({ identifier: 'ana', password: 'mala' }).expect(401);
      await api().get('/v1/auth/me').expect(401);
      const me = await api().get('/v1/auth/me').set(auth('ana')).expect(200);
      expect(me.body).toMatchObject({ id: ids.ana, username: 'ana', role: 'USER' });
    });
  });

  describe('login con Google/Apple', () => {
    const idp = (idToken: string, extra: Record<string, unknown> = {}) =>
      api().post('/v1/auth/google').send({ idToken, ...extra });

    it('cuenta nueva: exige aceptar términos; luego entra y verifica el correo', async () => {
      const tok = await signGoogle({ email: 'Nuevo.Usuario@gmail.com', email_verified: true }, 'g-nuevo');
      const denied = await idp(tok).expect(400);
      expect(denied.body.message).toBe('TERMS_REQUIRED');
      const ok = await idp(tok, { acceptTerms: true }).expect(200);
      expect(ok.body.user).toMatchObject({ username: 'nuevousuario', emailVerified: true, role: 'USER' });
      const again = await idp(tok).expect(200); // ya conocida: no pide términos de nuevo
      expect(again.body.user.id).toBe(ok.body.user.id);
      await api().get('/v1/auth/me').set({ Authorization: `Bearer ${ok.body.accessToken}` }).expect(200);
    });

    it('rechaza tokens inválidos (audiencia ajena, basura) y proveedores sin configurar', async () => {
      await idp(await signGoogle({ email: 'x@y.com', email_verified: true }, 'g-x', 'otra-app'), { acceptTerms: true }).expect(401);
      await idp('esto.no.es.un.token.valido').expect(401);
      await api().post('/v1/auth/apple').send({ idToken: 'x'.repeat(30) }).expect(501);
    });

    it('correo no verificado por el proveedor no se vincula a una cuenta existente', async () => {
      await api().post('/v1/auth/register')
        .send({ email: 'dueno@test.com', username: 'dueno', password: 'secreto123', acceptTerms: true }).expect(201);
      await idp(await signGoogle({ email: 'dueno@test.com', email_verified: false }, 'g-malo')).expect(409);
    });

    it('vincular a una cuenta local SIN verificar anula su contraseña y cierra sus sesiones (anti-secuestro)', async () => {
      const attacker = await api().post('/v1/auth/register')
        .send({ email: 'victima@test.com', username: 'atacante', password: 'claveDelAtacante', acceptTerms: true }).expect(201);
      const owner = await idp(await signGoogle({ email: 'victima@test.com', email_verified: true }, 'g-victima')).expect(200);
      expect(owner.body.user.id).toBe(attacker.body.user.id); // misma cuenta, ahora vinculada
      await api().post('/v1/auth/login').send({ identifier: 'victima@test.com', password: 'claveDelAtacante' }).expect(401);
      // La sesión del dueño funciona; el refresh token del atacante ya estaba revocado.
      await api().post('/v1/auth/refresh').send({ refreshToken: owner.body.refreshToken }).expect(200);
      await api().post('/v1/auth/refresh').send({ refreshToken: attacker.body.refreshToken }).expect(401);
    });
  });

  describe('publicaciones (F05)', () => {
    let postId: string;

    it('crea una publicación sin exponer claves de almacenamiento y extrae hashtags', async () => {
      const res = await publish('ana', {
        title: 'Hola', description: 'mi primera voz #Mundo', hashtags: ['#Voist'], audience: 'FOLLOWERS', category: 'historias',
      }).then((r) => { expect(r.status).toBe(201); return r; });
      postId = res.body.id;
      expect(res.body.hashtags.sort()).toEqual(['mundo', 'voist']);
      expect(res.body.durationMs).toBe(5000);
      expect(JSON.stringify(res.body)).not.toMatch(/audio\/|audioKey|assetId/);
    });

    it('valida el audio: ajeno, no listo, de otro propósito y ya usado', async () => {
      const foreign = await asset(ids.bob);
      await api().post('/v1/posts').set(auth('ana')).send({ assetId: foreign.id }).expect(400);
      const processing = await asset(ids.ana, { status: 'PROCESSING', key: null });
      await api().post('/v1/posts').set(auth('ana')).send({ assetId: processing.id }).expect(400);
      const bio = await asset(ids.ana, { purpose: 'VOICE_BIO' });
      await api().post('/v1/posts').set(auth('ana')).send({ assetId: bio.id }).expect(400);
      const used = await db.post.findUniqueOrThrow({ where: { id: postId } });
      await api().post('/v1/posts').set(auth('ana')).send({ assetId: used.assetId }).expect(409);
      await api().post('/v1/posts').set(auth('ana')).send({ assetId: 'no-uuid' }).expect(400);
      await api().post('/v1/posts').send({ assetId: foreign.id }).expect(401);
    });

    it('audiencia FOLLOWERS: solo seguidores aceptados', async () => {
      await api().get(`/v1/posts/${postId}`).expect(404);
      await api().get(`/v1/posts/${postId}`).set(auth('bob')).expect(404);
      await api().get(`/v1/posts/${postId}`).set(auth('ana')).expect(200);
      await api().post('/v1/users/ana/follow').set(auth('bob')).expect(200);
      await api().get(`/v1/posts/${postId}`).set(auth('bob')).expect(200);
      await api().get(`/v1/posts/${postId}`).set(auth('cami')).expect(404);
    });

    it('audiencia CLOSE_CIRCLE: solo el círculo cercano', async () => {
      await api().patch(`/v1/posts/${postId}`).set(auth('ana')).send({ audience: 'CLOSE_CIRCLE' }).expect(200);
      await api().get(`/v1/posts/${postId}`).set(auth('bob')).expect(404); // sigue a ana, pero no es del círculo
      await api().post('/v1/users/me/close-circle/bob').set(auth('ana')).expect(204);
      await api().get(`/v1/posts/${postId}`).set(auth('bob')).expect(200);
      await api().get(`/v1/posts/${postId}`).set(auth('cami')).expect(404);
      const list = await api().get('/v1/users/me/close-circle').set(auth('ana')).expect(200);
      expect(list.body.map((u: { username: string }) => u.username)).toEqual(['bob']);
      await api().post('/v1/users/me/close-circle/ana').set(auth('ana')).expect(400);
    });

    it('PRIVATE: solo el autor; PUBLIC: cualquiera, incluso anónimo', async () => {
      await api().patch(`/v1/posts/${postId}`).set(auth('ana')).send({ audience: 'PRIVATE' }).expect(200);
      await api().get(`/v1/posts/${postId}`).set(auth('bob')).expect(404);
      await api().get(`/v1/posts/${postId}`).set(auth('ana')).expect(200);
      await api().patch(`/v1/posts/${postId}`).set(auth('ana')).send({ audience: 'PUBLIC' }).expect(200);
      await api().get(`/v1/posts/${postId}`).expect(200);
    });

    it('solo el autor edita, borra y fija; el modo de escucha no se puede cambiar', async () => {
      await api().patch(`/v1/posts/${postId}`).set(auth('bob')).send({ title: 'x' }).expect(404);
      await api().delete(`/v1/posts/${postId}`).set(auth('bob')).expect(404);
      await api().post(`/v1/posts/${postId}/pin`).set(auth('bob')).expect(404);
      await api().patch(`/v1/posts/${postId}`).set(auth('ana')).send({ listenMode: 'ONE_LISTEN' }).expect(400);
    });

    it('hashtags: listado público y paginación por cursor', async () => {
      for (let i = 0; i < 2; i++) await publish('ana', { hashtags: ['musica'] }).then((r) => expect(r.status).toBe(201));
      await publish('ana', { hashtags: ['musica'], audience: 'PRIVATE' });
      const page1 = await api().get('/v1/posts/hashtag/musica?limit=1').expect(200);
      expect(page1.body.items).toHaveLength(1);
      expect(page1.body.nextCursor).toBeTruthy();
      const page2 = await api().get(`/v1/posts/hashtag/musica?limit=5&cursor=${page1.body.nextCursor}`).expect(200);
      expect(page2.body.items).toHaveLength(1); // la PRIVATE no aparece
      expect(page2.body.nextCursor).toBeNull();
      await api().get('/v1/posts/hashtag/%20').expect(400);
    });

    it('fijar: una sola fijada por perfil y primera en el listado', async () => {
      const all = await api().get('/v1/users/ana/posts?limit=50').set(auth('ana')).expect(200);
      const [a, b] = [all.body.items[2].id, all.body.items[1].id];
      await api().post(`/v1/posts/${a}/pin`).set(auth('ana')).expect(204);
      await api().post(`/v1/posts/${b}/pin`).set(auth('ana')).expect(204);
      const after = await api().get('/v1/users/ana/posts?limit=50').set(auth('ana')).expect(200);
      expect(after.body.items[0].id).toBe(b);
      expect(after.body.items.filter((p: { pinned: boolean }) => p.pinned)).toHaveLength(1);
      await api().delete(`/v1/posts/${b}/pin`).set(auth('ana')).expect(204);
    });

    it('cuenta privada: las publicaciones públicas solo las ven seguidores aceptados', async () => {
      await api().patch('/v1/users/me').set(auth('ana')).send({ isPrivate: true }).expect(200);
      const anon = await api().get('/v1/users/ana/posts').expect(200);
      expect(anon.body.items).toHaveLength(0);
      const cami = await api().get('/v1/users/ana/posts').set(auth('cami')).expect(200);
      expect(cami.body.items).toHaveLength(0);
      const bob = await api().get('/v1/users/ana/posts').set(auth('bob')).expect(200);
      expect(bob.body.items.length).toBeGreaterThan(0);
      await api().patch('/v1/users/me').set(auth('ana')).send({ isPrivate: false }).expect(200);
    });

    it('bloqueo: el bloqueado deja de ver perfil y publicaciones', async () => {
      await api().get(`/v1/posts/${postId}`).set(auth('cami')).expect(200);
      await api().post('/v1/users/ana/block').set(auth('cami')).expect(204);
      await api().get(`/v1/posts/${postId}`).set(auth('cami')).expect(404);
      await api().get('/v1/users/ana').set(auth('cami')).expect(404);
      await api().get(`/v1/posts/${postId}`).set(auth('ana')).expect(200);
      await api().delete('/v1/users/ana/block').set(auth('cami')).expect(204);
    });

    it('borrar es lógico: desaparece de todas partes', async () => {
      await api().delete(`/v1/posts/${postId}`).set(auth('ana')).expect(204);
      await api().get(`/v1/posts/${postId}`).set(auth('ana')).expect(404);
      const list = await api().get('/v1/users/ana/posts?limit=50').set(auth('ana')).expect(200);
      expect(list.body.items.find((p: { id: string }) => p.id === postId)).toBeUndefined();
    });

    it('límite de 20 publicaciones por día', async () => {
      const a = await asset(ids.cami);
      await db.post.createMany({
        data: Array.from({ length: 20 }, () => ({ authorId: ids.cami, status: 'READY' as const })),
      });
      await api().post('/v1/posts').set(auth('cami')).send({ assetId: a.id }).expect(429);
    });

    it('categorías disponibles y validación de categoría', async () => {
      const cats = await api().get('/v1/posts/categories').expect(200);
      expect(cats.body).toContain('humor');
      const a = await asset(ids.bob);
      await api().post('/v1/posts').set(auth('bob')).send({ assetId: a.id, category: 'inventada' }).expect(400);
    });
  });

  describe('bio de voz (F03.05)', () => {
    it('solo acepta un audio propio, listo y de propósito VOICE_BIO; no expone claves', async () => {
      const mine = await asset(ids.bob, { purpose: 'VOICE_BIO' });
      const foreign = await asset(ids.ana, { purpose: 'VOICE_BIO' });
      await api().patch('/v1/users/me').set(auth('bob')).send({ voiceBioAssetId: foreign.id }).expect(400);
      await api().patch('/v1/users/me').set(auth('bob')).send({ voiceBioAssetId: mine.id }).expect(200);
      const profile = await api().get('/v1/users/bob').expect(200);
      expect(profile.body.hasVoiceBio).toBe(true);
      expect(JSON.stringify(profile.body)).not.toMatch(/voiceBioKey|avatarKey|audio\//);
      await api().patch('/v1/users/me').set(auth('bob')).send({ voiceBioAssetId: null }).expect(200);
      expect((await api().get('/v1/users/bob')).body.hasVoiceBio).toBe(false);
    });
  });
});

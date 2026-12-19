import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { PrismaClient } from '@prisma/client';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import request from 'supertest';
import { matchStep, totp, stepAt } from '../src/admin/totp';
import { SanctionsService } from '../src/moderation/sanctions.service';

process.env.JWT_SECRET = 'e2e-secret';
process.env.DISABLE_AUDIO_QUEUE = '1';
process.env.DATABASE_URL ??= 'postgresql://voist:voist@localhost:5432/voist';

// Importar después de fijar el entorno.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { OIDC_VERIFIERS, OidcVerifier } = require('../src/auth/oidc.verifier');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { StorageService } = require('../src/audio/storage.service');
const { AudioQueue } = require('../src/audio/audio.queue');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { NotificationsService } = require('../src/notifications/notifications.service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const WebSocketClient = require('ws');

// El segundo factor del personal se prueba aparte (F12); en el resto de pruebas los tokens de personal no lo llevan.
process.env.ADMIN_MFA = 'off';

describe('Voist API (e2e, PostgreSQL real)', () => {
  let app: INestApplication;
  const db = new PrismaClient();
  const api = () => request(app.getHttpServer());
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  /** Almacenamiento simulado: lo «subido» por la app a una URL firmada. */
  const objects = new Map<string, Buffer>();
  let signGoogle: (claims: Record<string, unknown>, sub?: string, aud?: string) => Promise<string>;

  const register = async (name: string) => {
    const res = await api().post('/v1/auth/register')
      .send({ email: `${name}@test.com`, username: name, password: 'secreto123', acceptTerms: true, birthDate: '1990-05-17' }).expect(201);
    tokens[name] = res.body.accessToken;
    ids[name] = res.body.user.id;
    return res.body;
  };
  /** Alta directa en BD (sin pasar por el límite de 10 registros/min de la API). */
  const seedUser = async (name: string) => {
    // Con antigüedad: las cuentas nuevas (< 3 días) tienen un tope de publicaciones más bajo (F11.04).
    const u = await db.user.create({ data: { email: `${name}@test.com`, username: name, termsAcceptedAt: new Date(), createdAt: new Date(Date.now() - 30 * 86_400_000) } });
    ids[name] = u.id;
    tokens[name] = app.get(JwtService).sign({ sub: u.id, role: 'USER' });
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
      .overrideProvider(OIDC_VERIFIERS).useValue({ GOOGLE: google })
      // Sin S3: los fragmentos devuelven su propia clave, así se comprueba qué se entregó.
      .overrideProvider(StorageService).useValue({
        getBuffer: async (key: string) => objects.get(key) ?? Buffer.from(`bytes:${key}`),
        presignGet: async (key: string) => `https://s3.test/${key}?sig=1`,
        presignPut: async (key: string) => `https://s3.test/put/${key}?sig=1`,
        size: async (key: string) => objects.get(key)?.length ?? null,
        // Lo «subido» por la app: si la prueba no puso bytes, se asume un m4a válido.
        head: async (key: string, n: number) => objects.get(key)?.subarray(0, n) ?? Buffer.from('\0\0\0\x18ftypM4A \0\0\0\0'),
        remove: async (key: string) => { objects.delete(key); },
      }).compile();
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
      const ok = await idp(tok, { acceptTerms: true, birthDate: '1990-05-17' }).expect(200);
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
        .send({ email: 'dueno@test.com', username: 'dueno', password: 'secreto123', acceptTerms: true, birthDate: '1990-05-17' }).expect(201);
      await idp(await signGoogle({ email: 'dueno@test.com', email_verified: false }, 'g-malo')).expect(409);
    });

    it('vincular a una cuenta local SIN verificar anula su contraseña y cierra sus sesiones (anti-secuestro)', async () => {
      const attacker = await api().post('/v1/auth/register')
        .send({ email: 'victima@test.com', username: 'atacante', password: 'claveDelAtacante', acceptTerms: true, birthDate: '1990-05-17' }).expect(201);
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
      expect(profile.body.voiceBio.url).toContain('?sig='); // URL firmada, nunca la clave
      expect(profile.body.voiceBio.durationMs).toBe(mine.durationMs);
      expect(JSON.stringify(profile.body)).not.toMatch(/voiceBioKey|avatarKey/);
      await api().patch('/v1/users/me').set(auth('bob')).send({ voiceBioAssetId: null }).expect(200);
      const gone = (await api().get('/v1/users/bob')).body;
      expect(gone.hasVoiceBio).toBe(false);
      expect(gone.voiceBio).toBeNull();
    });
  });

  describe('foto de perfil', () => {
    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
    const startUpload = (who: string, contentType = 'image/png', sizeBytes = PNG.length) =>
      api().post('/v1/users/me/avatar/upload-url').set(auth(who)).send({ contentType, sizeBytes });

    it('subir, completar, verla en el perfil, reemplazarla y quitarla', async () => {
      await api().post('/v1/users/me/avatar/upload-url').send({ contentType: 'image/png', sizeBytes: 10 }).expect(401);
      const up = await startUpload('cami').expect(201);
      expect(up.body.key).toMatch(new RegExp(`^avatars/${ids.cami}/`));
      expect(up.body.uploadUrl).toContain(up.body.key);
      // Sin subir el archivo todavía.
      await api().post('/v1/users/me/avatar/complete').set(auth('cami')).send({ key: up.body.key }).expect(400);
      objects.set(up.body.key, PNG);
      const done = await api().post('/v1/users/me/avatar/complete').set(auth('cami')).send({ key: up.body.key }).expect(200);
      expect(done.body.hasAvatar).toBe(true);
      const profile = (await api().get('/v1/users/cami')).body;
      expect(profile.hasAvatar).toBe(true);
      expect(profile.avatarUrl).toContain('?sig=');
      expect(JSON.stringify(profile)).not.toMatch(/avatarKey/);

      // Reemplazar borra la anterior.
      const up2 = await startUpload('cami').expect(201);
      objects.set(up2.body.key, PNG);
      await api().post('/v1/users/me/avatar/complete').set(auth('cami')).send({ key: up2.body.key }).expect(200);
      expect(objects.has(up.body.key)).toBe(false);

      await api().delete('/v1/users/me/avatar').set(auth('cami')).expect(204);
      const after = (await api().get('/v1/users/cami')).body;
      expect(after.hasAvatar).toBe(false);
      expect(after.avatarUrl).toBeNull();
      expect(objects.has(up2.body.key)).toBe(false);
    });

    it('rechaza formatos, tamaños, claves ajenas y archivos que no son imagen', async () => {
      await startUpload('cami', 'image/gif').expect(400);
      await startUpload('cami', 'image/png', 3 * 1024 * 1024).expect(400);
      const mine = await startUpload('cami').expect(201);
      // Una clave emitida a otra persona no sirve.
      await api().post('/v1/users/me/avatar/complete').set(auth('bob')).send({ key: mine.body.key }).expect(400);
      // Un .png que en realidad es otra cosa.
      objects.set(mine.body.key, Buffer.from('<?php echo 1; ?>'));
      await api().post('/v1/users/me/avatar/complete').set(auth('cami')).send({ key: mine.body.key }).expect(400);
      expect(objects.has(mine.body.key)).toBe(false);
      expect((await api().get('/v1/users/cami')).body.hasAvatar).toBe(false);
    });
  });
  describe('reproducción y OneListen (F06)', () => {
    const SEG = [4000, 4000, 4000, 4000, 2000]; // 18 s
    const DEV_A = 'device-aaaaaaaa';
    const DEV_B = 'device-bbbbbbbb';
    let n = 0;
    const post = (authorKey: string, over: Record<string, unknown> = {}) =>
      db.post.create({
        data: {
          authorId: ids[authorKey], title: `p${++n}`, audience: 'PUBLIC', status: 'READY', listenMode: 'ONE_LISTEN',
          audioKey: `audio/${ids[authorKey]}/p${n}.m4a`, durationMs: 18_000, segmentsMs: SEG, waveform: [1, 2], ...over,
        } as any,
      });
    const play = (as: string, postId: string, body: Record<string, unknown> = {}) =>
      api().post(`/v1/posts/${postId}/play`).set(auth(as)).send({ deviceId: DEV_A, ...body });
    const sessionRow = (postId: string, as: string) =>
      db.listenSession.findUniqueOrThrow({ where: { postId_userId: { postId, userId: ids[as] } } });
    const sessionOf = (res: { body: { playlistUrl: string; sessionId: string } }) => ({
      sid: res.body.sessionId, url: res.body.playlistUrl, token: res.body.playlistUrl.split('?t=')[1],
    });
    /** Retrocede el reloj de la sesión: simula que pasó tiempo real sin esperar. */
    const age = (id: string, ms: number, over: Record<string, unknown> = {}) =>
      db.$executeRawUnsafe(
        `UPDATE "ListenSession" SET "resumedAt" = "resumedAt" - ($1 || ' milliseconds')::interval, "lastSeenAt" = now() WHERE id = $2`,
        String(ms), id,
      ).then(() => (Object.keys(over).length ? db.listenSession.update({ where: { id }, data: over }) : undefined));

    beforeAll(async () => {
      for (const u of ['rita', 'lia', 'max']) await seedUser(u);
    });

    it('modo ilimitado: URL firmada de corta vida, sin sesión; el contador sube una vez por persona', async () => {
      const p = await post('rita', { listenMode: 'UNLIMITED' });
      const r1 = await play('lia', p.id).expect(200);
      expect(r1.body).toMatchObject({ mode: 'UNLIMITED', durationMs: 18_000 });
      expect(r1.body.url).toContain('https://s3.test/');
      await play('lia', p.id).expect(200);
      await play('max', p.id).expect(200);
      expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).playCount).toBe(2);
      expect(await db.listenSession.count({ where: { postId: p.id } })).toBe(0);
      await api().post(`/v1/posts/${p.id}/play`).send({ deviceId: DEV_A }).expect(401);
    });

    it('abrir la publicación no consume; el autoplay exige confirmación y no crea sesión sin ella', async () => {
      const p = await post('rita');
      await api().get(`/v1/posts/${p.id}`).set(auth('lia')).expect(200);
      expect((await api().get(`/v1/posts/${p.id}/listen-state`).set(auth('lia'))).body.status).toBe('AVAILABLE');
      const denied = await play('lia', p.id, { autoplay: true }).expect(409);
      expect(denied.body.code).toBe('CONFIRMATION_REQUIRED');
      expect(await db.listenSession.count({ where: { postId: p.id } })).toBe(0);
      await play('lia', p.id, { autoplay: true, confirmed: true }).expect(200);
      expect(await db.listenSession.count({ where: { postId: p.id } })).toBe(1);
    });

    it('el autor y las publicaciones no visibles: el autor escucha sin límite; sin acceso = 404', async () => {
      const own = await post('rita');
      for (let i = 0; i < 3; i++) expect((await play('rita', own.id).expect(200)).body.mode).toBe('UNLIMITED');
      const hidden = await post('rita', { audience: 'FOLLOWERS' });
      await play('lia', hidden.id).expect(404);
    });

    it('reserva atómica: 10 peticiones simultáneas crean una única sesión', async () => {
      const p = await post('rita');
      const results = await Promise.all(Array.from({ length: 10 }, () => play('lia', p.id)));
      for (const r of results) expect(r.status).toBe(200);
      expect(new Set(results.map((r) => r.body.sessionId)).size).toBe(1);
      expect(await db.listenSession.count({ where: { postId: p.id } })).toBe(1);
      expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).playCount).toBe(1);
      // Otra persona tiene su propia sesión.
      const other = await play('max', p.id).expect(200);
      expect(other.body.sessionId).not.toBe(results[0].body.sessionId);
    });

    it('entrega a ritmo real: nunca más de ~2 fragmentos por delante y sin volver atrás', async () => {
      const p = await post('rita');
      const r = await play('lia', p.id).expect(200);
      const { sid, token } = sessionOf(r);
      const pl = await api().get(r.body.playlistUrl).expect(200);
      expect(pl.headers['content-type']).toContain('mpegurl');
      // Fragmento en curso + 2 por delante; el resto no se anuncia.
      for (const k of [0, 1, 2]) expect(pl.text).toContain(`seg/${k}.ts`);
      expect(pl.text).not.toContain('seg/3.ts');
      expect(pl.text).not.toContain('ENDLIST');
      const seg0 = await api().get(`/v1/playback/${sid}/seg/0.ts?t=${token}`).expect(200);
      expect(seg0.body.toString()).toContain(`audio/${ids.rita}/p${n}/seg_000.ts`);
      await api().get(`/v1/playback/${sid}/seg/2.ts?t=${token}`).expect(200);
      // Intentar descargar todo de golpe: el fragmento 3 aún no toca.
      const early = await api().get(`/v1/playback/${sid}/seg/3.ts?t=${token}`).expect(429);
      expect(early.body.code).toBe('TOO_EARLY');
      expect(early.body.retryAfterSeconds).toBeGreaterThan(0);
      await api().get(`/v1/playback/${sid}/seg/4.ts?t=${token}`).expect(429);

      // Pasan 5 s reales: se anuncia el 3; el 0 aún se tolera (reintento de red).
      await age(sid, 5000);
      const pl2 = await api().get(r.body.playlistUrl).expect(200);
      expect(pl2.text).toContain('seg/3.ts');
      expect(pl2.text).not.toContain('seg/4.ts');
      expect(pl2.text).toContain('MEDIA-SEQUENCE:1');
      await api().get(`/v1/playback/${sid}/seg/3.ts?t=${token}`).expect(200);
      await api().get(`/v1/playback/${sid}/seg/0.ts?t=${token}`).expect(200);
      // Pasan 4 s más: termina la lista y el fragmento 0 ya no se entrega.
      await age(sid, 4000);
      const pl3 = await api().get(r.body.playlistUrl).expect(200);
      expect(pl3.text).toContain('ENDLIST');
      expect(pl3.text).toContain('MEDIA-SEQUENCE:2');
      const back = await api().get(`/v1/playback/${sid}/seg/0.ts?t=${token}`).expect(403);
      expect(back.body.code).toBe('NO_REWIND');
      await api().get(`/v1/playback/${sid}/seg/9.ts?t=${token}`).expect(404);
    });

    it('credenciales: sin token, token ajeno o de acceso no sirven; el token de escucha no es sesión de usuario', async () => {
      const p = await post('rita');
      const r = await play('lia', p.id).expect(200);
      const { sid, token } = sessionOf(r);
      await api().get(`/v1/playback/${sid}/index.m3u8`).expect(401);
      await api().get(`/v1/playback/${sid}/seg/0.ts?t=${tokens.lia}`).expect(401);
      const otherPost = await post('rita');
      const o = await play('lia', otherPost.id).expect(200);
      await api().get(`/v1/playback/${sid}/seg/0.ts?t=${sessionOf(o).token}`).expect(401); // de otra sesión
      await api().get('/v1/auth/me').set({ Authorization: `Bearer ${token}` }).expect(401);
      await api().get(`/v1/playback/${sid}/seg/abc.ts?t=${token}`).expect(404);
    });

    it('pausa y continuación: conserva lo escuchado; no entrega bytes en pausa; otro dispositivo solo si está en pausa', async () => {
      const p = await post('rita');
      const r = await play('lia', p.id).expect(200);
      const { sid, token } = sessionOf(r);
      await age(sid, 3000);
      const paused = await api().post(`/v1/playback/${sid}/pause`).set(auth('lia')).send({ deviceId: DEV_A }).expect(200);
      expect(paused.body.status).toBe('PAUSED');
      expect(paused.body.elapsedMs).toBeGreaterThanOrEqual(3000);
      await api().post(`/v1/playback/${sid}/pause`).set(auth('lia')).send({ deviceId: DEV_A }).expect(200); // idempotente
      expect((await sessionRow(p.id, 'lia')).accumulatedMs).toBeLessThan(3500);
      const blocked = await api().get(`/v1/playback/${sid}/seg/0.ts?t=${token}`).expect(409);
      expect(blocked.body.code).toBe('PAUSED');
      await api().get(r.body.playlistUrl).expect(409);

      // Continúa en OTRO dispositivo: misma sesión, mismo tiempo acumulado; el primero queda fuera.
      const resumed = await play('lia', p.id, { deviceId: DEV_B }).expect(200);
      expect(resumed.body.sessionId).toBe(sid);
      expect(resumed.body.positionMs).toBeGreaterThanOrEqual(3000);
      const b = sessionOf(resumed);
      await api().get(`/v1/playback/${sid}/seg/1.ts?t=${b.token}`).expect(200);
      const stale = await api().get(`/v1/playback/${sid}/seg/1.ts?t=${token}`).expect(409);
      expect(stale.body.code).toBe('OTHER_DEVICE');
      // Mientras B esté activo, A no puede quitarle la sesión.
      const clash = await play('lia', p.id, { deviceId: DEV_A }).expect(409);
      expect(clash.body.code).toBe('ACTIVE_ON_OTHER_DEVICE');
    });

    it('interrupción de red: sin latidos pasa a pausa sin contar el silencio y se puede continuar dentro de la ventana', async () => {
      const p = await post('rita');
      const r = await play('lia', p.id).expect(200);
      const { sid } = sessionOf(r);
      // 2 s de escucha y luego 40 s sin señal.
      await db.$executeRawUnsafe(
        `UPDATE "ListenSession" SET "resumedAt" = now() - interval '42 seconds', "lastSeenAt" = now() - interval '40 seconds' WHERE id = $1`, sid,
      );
      const st = await api().get(`/v1/posts/${p.id}/listen-state`).set(auth('lia')).expect(200);
      expect(st.body.status).toBe('PAUSED');
      expect(st.body.elapsedMs).toBeGreaterThanOrEqual(1900);
      expect(st.body.elapsedMs).toBeLessThan(3000);
      const again = await play('lia', p.id).expect(200);
      expect(again.body.sessionId).toBe(sid);
    });

    it('caduca: pausa más larga que la ventana → sin sesión nueva ni bytes', async () => {
      const p = await post('rita');
      const r = await play('lia', p.id).expect(200);
      const { sid, token } = sessionOf(r);
      await api().post(`/v1/playback/${sid}/pause`).set(auth('lia')).send({ deviceId: DEV_A }).expect(200);
      await db.listenSession.update({ where: { id: sid }, data: { pausedAt: new Date(Date.now() - 3 * 60_000) } });
      const denied = await play('lia', p.id).expect(403);
      expect(denied.body.code).toBe('ONE_LISTEN_EXPIRED');
      await api().get(`/v1/playback/${sid}/seg/0.ts?t=${token}`).expect(403);
      await play('lia', p.id).expect(403);
      expect(await db.listenSession.count({ where: { postId: p.id } })).toBe(1);
    });

    it('consumir: no se puede dar por terminada antes de tiempo; al terminar queda bloqueada con sus metadatos', async () => {
      const p = await post('rita');
      const r = await play('lia', p.id).expect(200);
      const { sid, token } = sessionOf(r);
      const early = await api().post(`/v1/playback/${sid}/finish`).set(auth('lia')).send({ deviceId: DEV_A }).expect(409);
      expect(early.body.code).toBe('NOT_FINISHED');
      await api().post(`/v1/playback/${sid}/heartbeat`).set(auth('lia')).send({ deviceId: DEV_A, positionMs: 2000 }).expect(200);

      await age(sid, 16_000);
      const done = await api().post(`/v1/playback/${sid}/finish`).set(auth('lia')).send({ deviceId: DEV_A }).expect(200);
      expect(done.body.status).toBe('CONSUMED');
      await api().post(`/v1/playback/${sid}/finish`).set(auth('lia')).send({ deviceId: DEV_A }).expect(200); // idempotente

      const denied = await play('lia', p.id, { deviceId: DEV_B }).expect(403);
      expect(denied.body.code).toBe('ONE_LISTEN_CONSUMED');
      await api().get(`/v1/playback/${sid}/seg/0.ts?t=${token}`).expect(403);
      expect((await api().get(`/v1/posts/${p.id}/listen-state`).set(auth('lia'))).body.status).toBe('CONSUMED');

      const hist = await api().get('/v1/playback/history').set(auth('lia')).expect(200);
      const entry = hist.body.items.find((i: any) => i.post.id === p.id);
      expect(entry).toMatchObject({ completed: true, locked: true });
      expect(entry.post.title).toBe(p.title);
      expect(JSON.stringify(hist.body)).not.toMatch(/audioKey|segmentsMs|audio\//);
      // Otra persona sigue pudiendo escucharla una vez.
      await play('max', p.id).expect(200);
    });

    it('si el tiempo real ya cubre la duración, el servidor la consume solo (aunque la app no avise)', async () => {
      const p = await post('rita');
      const r = await play('lia', p.id).expect(200);
      const { sid } = sessionOf(r);
      await age(sid, 19_000);
      await api().get(r.body.playlistUrl).expect(403);
      expect((await sessionRow(p.id, 'lia')).status).toBe('CONSUMED');
    });

    it('la sesión es solo de su dueño; la posición declarada se limita a lo autorizado', async () => {
      const p = await post('rita');
      const r = await play('lia', p.id).expect(200);
      const { sid } = sessionOf(r);
      await api().post(`/v1/playback/${sid}/pause`).set(auth('max')).send({ deviceId: DEV_A }).expect(404);
      await api().post(`/v1/playback/${sid}/heartbeat`).set(auth('lia')).send({ deviceId: DEV_A, positionMs: 9_999 }).expect(200);
      expect((await sessionRow(p.id, 'lia')).positionMs).toBeLessThanOrEqual(8100);
      await api().post(`/v1/playback/${sid}/heartbeat`).set(auth('lia')).send({ deviceId: DEV_B, positionMs: 1 }).expect(409);
    });

    it('un audio sin fragmentos (aún no migrado) responde 422 y no crea sesión', async () => {
      const p = await post('rita', { segmentsMs: [] });
      const res = await play('lia', p.id).expect(422);
      expect(res.body.code).toBe('NOT_STREAMABLE');
      expect(await db.listenSession.count({ where: { postId: p.id } })).toBe(0);
    });
  });
  describe('feed (F07)', () => {
    let n = 0;
    const mk = (authorKey: string, over: Record<string, unknown> = {}) =>
      db.post.create({
        data: {
          authorId: ids[authorKey], title: `f${++n}`, audience: 'PUBLIC', status: 'READY', listenMode: 'UNLIMITED',
          audioKey: `audio/${ids[authorKey]}/f${n}.m4a`, durationMs: 5000, segmentsMs: [4000, 1000], waveform: [1, 2], ...over,
        } as any,
      });
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
    const titles = (res: { body: { items: { title: string }[] } }) => res.body.items.map((i) => i.title);
    const following = (as: string, qs = '') => api().get(`/v1/feed/following${qs}`).set(auth(as));
    const discover = (as: string | null, qs = '') => {
      const r = api().get(`/v1/feed/discover${qs}`);
      return as ? r.set(auth(as)) : r;
    };
    const P: Record<string, any> = {};

    beforeAll(async () => {
      // Publicaciones de las pruebas anteriores llenarían el "Para ti" global: se parte de cero.
      await db.post.deleteMany();
      for (const u of ['fran', 'gus', 'hana', 'ivo']) await seedUser(u);
      await api().post('/v1/users/gus/follow').set(auth('fran')).expect(200);
      await api().post('/v1/users/hana/follow').set(auth('fran')).expect(200);
      P.g1 = await mk('gus', { createdAt: hoursAgo(5), title: 'g-viejo' });
      P.h1 = await mk('hana', { createdAt: hoursAgo(3), title: 'h-medio' });
      P.g2 = await mk('gus', { createdAt: hoursAgo(1), title: 'g-nuevo' });
      P.gFollowers = await mk('gus', { createdAt: hoursAgo(2), title: 'g-seguidores', audience: 'FOLLOWERS' });
      P.gPrivate = await mk('gus', { createdAt: hoursAgo(2), title: 'g-privado', audience: 'PRIVATE' });
      P.i1 = await mk('ivo', { createdAt: hoursAgo(1), title: 'i-no-seguido' });
      P.own = await mk('fran', { createdAt: hoursAgo(1), title: 'f-propio' });
    });

    it('siguiendo: requiere sesión; solo lo de quien sigo, de lo más nuevo a lo más viejo, sin lo propio ni lo no visible', async () => {
      await api().get('/v1/feed/following').expect(401);
      const res = await following('fran').expect(200);
      expect(titles(res)).toEqual(['g-nuevo', 'g-seguidores', 'h-medio', 'g-viejo']);
      expect(res.body.nextCursor).toBeNull();
      expect(JSON.stringify(res.body)).not.toMatch(/audioKey|segmentsMs|assetId|audio\//);
      expect((await following('ivo').expect(200)).body.items).toEqual([]); // no sigue a nadie
    });

    it('siguiendo: paginación por cursor sin repetir ni saltar', async () => {
      const a = await following('fran', '?limit=3').expect(200);
      expect(titles(a)).toEqual(['g-nuevo', 'g-seguidores', 'h-medio']);
      expect(a.body.nextCursor).toBeTruthy();
      const b = await following('fran', `?limit=3&cursor=${a.body.nextCursor}`).expect(200);
      expect(titles(b)).toEqual(['g-viejo']);
      expect(b.body.nextCursor).toBeNull();
    });

    it('silenciar oculta al autor del feed (y de "Para ti"); dejar de silenciar lo devuelve', async () => {
      await api().post('/v1/users/gus/mute').set(auth('fran')).expect(204);
      expect(titles(await following('fran'))).toEqual(['h-medio']);
      expect(titles(await discover('fran')).some((t) => t.startsWith('g-'))).toBe(false);
      await api().delete('/v1/users/gus/mute').set(auth('fran')).expect(204);
      expect(titles(await following('fran')).length).toBe(4);
    });

    it('dejar de seguir o bloquear saca al autor del feed', async () => {
      await api().post('/v1/users/ivo/follow').set(auth('fran')).expect(200);
      expect(titles(await following('fran'))).toContain('i-no-seguido');
      await api().post('/v1/users/ivo/block').set(auth('fran')).expect(204);
      expect(titles(await following('fran'))).not.toContain('i-no-seguido');
      await api().delete('/v1/users/ivo/block').set(auth('fran')).expect(204);
      await api().delete('/v1/users/ivo/follow').set(auth('fran')).expect(204);
      expect(titles(await following('fran'))).not.toContain('i-no-seguido');
    });

    it('para ti: anónimo ve solo lo público; con sesión no ve lo propio ni lo no visible', async () => {
      const anon = await discover(null).expect(200);
      expect(titles(anon)).toEqual(expect.arrayContaining(['g-nuevo', 'h-medio', 'i-no-seguido', 'f-propio']));
      expect(titles(anon)).not.toContain('g-seguidores');
      expect(titles(anon)).not.toContain('g-privado');
      const mine = await discover('fran').expect(200);
      expect(titles(mine)).not.toContain('f-propio');
      expect(titles(mine)).not.toContain('g-privado');
      expect(mine.body.items[0].viewer).toBeDefined();
      expect(anon.body.items[0].viewer).toBeUndefined();
    });

    it('para ti: la interacción sube una publicación, la antigüedad la baja, y filtra por categoría', async () => {
      await db.post.update({ where: { id: P.g1.id }, data: { playCount: 500, likeCount: 100, category: 'humor' } });
      const res = await discover('ivo').expect(200);
      const order = titles(res);
      expect(order.indexOf('g-viejo')).toBeLessThan(order.indexOf('h-medio')); // 5 h con mucha interacción vs 3 h sin nada
      const humor = await discover('ivo', '?category=humor').expect(200);
      expect(titles(humor)).toEqual(['g-viejo']);
      await discover('ivo', '?category=inventada').expect(400);
    });

    it('para ti: paginación estable (sin repetidos ni huecos) y cursor inválido = 400', async () => {
      const all = titles(await discover('ivo', '?limit=50'));
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < 20; i++) {
        const r: any = await discover('ivo', `?limit=2${cursor ? `&cursor=${cursor}` : ''}`).expect(200);
        seen.push(...titles(r));
        cursor = r.body.nextCursor;
        if (!cursor) break;
      }
      expect(seen).toEqual(all);
      expect(new Set(seen).size).toBe(seen.length);
      await discover('ivo', '?cursor=basura').expect(400);
    });

    it('un OneListen ya consumido sale de "Para ti" pero en "Siguiendo" aparece marcado como bloqueado', async () => {
      const one = await mk('gus', { createdAt: hoursAgo(0.5), title: 'g-una-vez', listenMode: 'ONE_LISTEN' });
      expect(titles(await discover('fran'))).toContain('g-una-vez');
      await db.listenSession.create({
        data: { postId: one.id, userId: ids.fran, deviceId: 'device-xxxxxxxx', status: 'CONSUMED', consumedAt: new Date(), expiresAt: new Date(Date.now() + 1e6) },
      });
      await db.playHistory.create({ data: { userId: ids.fran, postId: one.id, completed: true } });
      expect(titles(await discover('fran'))).not.toContain('g-una-vez');
      const f = await following('fran').expect(200);
      const item = f.body.items.find((i: any) => i.title === 'g-una-vez');
      expect(item.viewer).toEqual({ liked: false, saved: false, canReply: true, listened: true, locked: true });
      expect(f.body.items.find((i: any) => i.title === 'g-nuevo').viewer).toEqual({ liked: false, saved: false, canReply: true, listened: false, locked: false });
    });

    it('cuenta privada: sus publicaciones solo llegan a seguidores aceptados, no a solicitudes pendientes', async () => {
      await api().patch('/v1/users/me').set(auth('hana')).send({ isPrivate: true }).expect(200);
      await api().post('/v1/users/hana/follow').set(auth('ivo')).expect(200); // queda pendiente
      expect(titles(await following('ivo'))).toEqual([]);
      expect(titles(await discover('ivo'))).not.toContain('h-medio');
      expect(titles(await discover(null))).not.toContain('h-medio');
      expect(titles(await following('fran'))).toContain('h-medio'); // fran ya la seguía (aceptado)
    });
  });
  describe('me gusta y respuestas de voz (F08)', () => {
    let n = 0;
    const mkPost = (authorKey: string, over: Record<string, unknown> = {}) =>
      db.post.create({
        data: {
          authorId: ids[authorKey], title: `i${++n}`, audience: 'PUBLIC', status: 'READY', listenMode: 'UNLIMITED',
          audioKey: `audio/${ids[authorKey]}/i${n}.m4a`, durationMs: 5000, segmentsMs: [4000, 1000], ...over,
        } as any,
      });
    const replyAsset = (ownerKey: string, over: Record<string, unknown> = {}) =>
      asset(ids[ownerKey], { purpose: 'REPLY', durationMs: 7000, ...over });
    const like = (as: string, id: string) => api().post(`/v1/posts/${id}/like`).set(auth(as));
    const unlike = (as: string, id: string) => api().delete(`/v1/posts/${id}/like`).set(auth(as));
    const reply = async (as: string, postId: string, status = 201, over: Record<string, unknown> = {}) =>
      api().post(`/v1/posts/${postId}/replies`).set(auth(as)).send({ assetId: (await replyAsset(as, over)).id }).expect(status);
    const likesOf = async (id: string) => (await db.post.findUniqueOrThrow({ where: { id } })).likeCount;

    beforeAll(async () => {
      for (const u of ['olga', 'pablo', 'quino', 'rosa']) await seedUser(u);
    });

    it('me gusta: requiere sesión, es idempotente y el contador sigue a los likes reales', async () => {
      const p = await mkPost('olga');
      await api().post(`/v1/posts/${p.id}/like`).expect(401);
      expect((await like('pablo', p.id).expect(200)).body).toEqual({ liked: true, likes: 1 });
      expect((await like('pablo', p.id).expect(200)).body).toEqual({ liked: true, likes: 1 }); // repetir no suma
      expect((await like('quino', p.id).expect(200)).body.likes).toBe(2);
      expect((await unlike('pablo', p.id).expect(200)).body).toEqual({ liked: false, likes: 1 });
      expect((await unlike('pablo', p.id).expect(200)).body.likes).toBe(1); // quitar de nuevo no resta
      expect(await db.like.count({ where: { postId: p.id } })).toBe(1);
    });

    it('20 likes simultáneos de la misma persona cuentan uno solo', async () => {
      const p = await mkPost('olga');
      const rs = await Promise.all(Array.from({ length: 20 }, () => like('pablo', p.id)));
      for (const r of rs) expect(r.status).toBe(200);
      expect(await likesOf(p.id)).toBe(1);
      expect(await db.like.count({ where: { postId: p.id } })).toBe(1);
      const out = await Promise.all(Array.from({ length: 10 }, () => unlike('pablo', p.id)));
      for (const r of out) expect(r.status).toBe(200);
      expect(await likesOf(p.id)).toBe(0);
    });

    it('solo se puede dar like a lo que se puede ver (privado, bloqueos, borrado → 404)', async () => {
      const priv = await mkPost('olga', { audience: 'PRIVATE' });
      await like('pablo', priv.id).expect(404);
      const pub = await mkPost('olga');
      await api().post('/v1/users/pablo/block').set(auth('olga')).expect(204);
      await like('pablo', pub.id).expect(404);
      await api().delete('/v1/users/pablo/block').set(auth('olga')).expect(204);
      await like('pablo', pub.id).expect(200);
      await db.post.update({ where: { id: pub.id }, data: { deletedAt: new Date() } });
      await like('quino', pub.id).expect(404);
      await api().post('/v1/posts/no-es-uuid/like').set(auth('pablo')).expect(400);
    });

    it('el corazón aparece en el detalle y en el feed; "mis me gusta" lista y pagina', async () => {
      const a = await mkPost('olga', { title: 'ia' });
      const b = await mkPost('olga', { title: 'ib' });
      const c = await mkPost('olga', { title: 'ic' });
      await like('rosa', a.id); await like('rosa', b.id); await like('rosa', c.id);
      expect((await api().get(`/v1/posts/${a.id}`).set(auth('rosa')).expect(200)).body.viewer).toEqual({ liked: true, saved: false, canReply: true });
      expect((await api().get(`/v1/posts/${a.id}`).set(auth('pablo')).expect(200)).body.viewer).toEqual({ liked: false, saved: false, canReply: true });
      expect((await api().get(`/v1/posts/${a.id}`).expect(200)).body.viewer).toBeUndefined();
      const feed = await api().get('/v1/feed/discover?limit=50').set(auth('rosa')).expect(200);
      expect(feed.body.items.find((i: any) => i.id === a.id).viewer.liked).toBe(true);

      const p1 = await api().get('/v1/users/me/likes?limit=2').set(auth('rosa')).expect(200);
      expect(p1.body.items.map((i: any) => i.title)).toEqual(['ic', 'ib']);
      const p2 = await api().get(`/v1/users/me/likes?limit=2&cursor=${p1.body.nextCursor}`).set(auth('rosa')).expect(200);
      expect(p2.body.items.map((i: any) => i.title)).toEqual(['ia']);
      expect(p2.body.nextCursor).toBeNull();
      expect(JSON.stringify(p1.body)).not.toMatch(/audioKey|segmentsMs|audio\//);
      // Si deja de ser visible, sale de la lista.
      await db.post.update({ where: { id: c.id }, data: { deletedAt: new Date() } });
      expect((await api().get('/v1/users/me/likes').set(auth('rosa'))).body.items.map((i: any) => i.title)).toEqual(['ib', 'ia']);
    });

    it('respuesta de voz: crea, cuenta, lista en orden y no expone claves', async () => {
      const p = await mkPost('olga');
      const r1 = await reply('pablo', p.id);
      expect(r1.body).toMatchObject({ postId: p.id, durationMs: 7000, author: { username: 'pablo' } });
      expect(JSON.stringify(r1.body)).not.toMatch(/audioKey|assetId|audio\//);
      const r2 = await reply('quino', p.id);
      expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).replyCount).toBe(2);
      const list = await api().get(`/v1/posts/${p.id}/replies`).set(auth('olga')).expect(200);
      expect(list.body.items.map((i: any) => i.id)).toEqual([r1.body.id, r2.body.id]);
      const page1 = await api().get(`/v1/posts/${p.id}/replies?limit=1`).set(auth('olga')).expect(200);
      const page2 = await api().get(`/v1/posts/${p.id}/replies?limit=1&cursor=${page1.body.nextCursor}`).set(auth('olga')).expect(200);
      expect([page1.body.items[0].id, page2.body.items[0].id]).toEqual([r1.body.id, r2.body.id]);
      expect(page2.body.nextCursor).toBeNull();
      await api().get(`/v1/posts/${p.id}/replies`).expect(401);
    });

    it('valida el audio de la respuesta: ajeno, de otro propósito, sin procesar o ya usado', async () => {
      const p = await mkPost('olga');
      const post = (as: string, assetId: string) => api().post(`/v1/posts/${p.id}/replies`).set(auth(as)).send({ assetId });
      await post('pablo', (await replyAsset('quino')).id).expect(400); // ajeno
      await post('pablo', (await asset(ids.pablo, { purpose: 'POST' })).id).expect(400); // propósito POST
      await post('pablo', (await replyAsset('pablo', { status: 'PROCESSING' })).id).expect(400);
      const ok = await replyAsset('pablo');
      await post('pablo', ok.id).expect(201);
      await post('pablo', ok.id).expect(409); // ya usado
      await post('pablo', 'nope').expect(400);
    });

    it('no se responde a lo que no se ve; respuestas de personas bloqueadas desaparecen para ambos', async () => {
      const priv = await mkPost('olga', { audience: 'PRIVATE' });
      await reply('pablo', priv.id, 404);
      await api().get(`/v1/posts/${priv.id}/replies`).set(auth('pablo')).expect(404);

      const p = await mkPost('olga');
      const rp = await reply('pablo', p.id);
      await reply('quino', p.id);
      await api().post('/v1/users/pablo/block').set(auth('quino')).expect(204);
      const seenByQuino = await api().get(`/v1/posts/${p.id}/replies`).set(auth('quino')).expect(200);
      expect(seenByQuino.body.items.map((i: any) => i.author.username)).toEqual(['quino']);
      await api().post(`/v1/replies/${rp.body.id}/play`).set(auth('quino')).expect(404);
      const seenByPablo = await api().get(`/v1/posts/${p.id}/replies`).set(auth('pablo')).expect(200);
      expect(seenByPablo.body.items.map((i: any) => i.author.username)).toEqual(['pablo']); // y a la inversa
      await api().delete('/v1/users/pablo/block').set(auth('quino')).expect(204);
    });

    it('borrar: la autora o el autor de la publicación; un tercero no; el contador baja una sola vez', async () => {
      const p = await mkPost('olga');
      const r1 = await reply('pablo', p.id);
      const r2 = await reply('pablo', p.id);
      await api().delete(`/v1/replies/${r1.body.id}`).set(auth('quino')).expect(403);
      await api().delete(`/v1/replies/${r1.body.id}`).set(auth('pablo')).expect(204);
      await api().delete(`/v1/replies/${r1.body.id}`).set(auth('pablo')).expect(404); // ya borrada
      await api().delete(`/v1/replies/${r2.body.id}`).set(auth('olga')).expect(204); // el autor modera su hilo
      expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).replyCount).toBe(0);
      expect((await api().get(`/v1/posts/${p.id}/replies`).set(auth('olga'))).body.items).toEqual([]);
    });

    it('oír una respuesta: URL firmada de corta vida, solo si se puede ver la publicación', async () => {
      const p = await mkPost('olga');
      const r = await reply('pablo', p.id);
      const play = await api().post(`/v1/replies/${r.body.id}/play`).set(auth('quino')).expect(200);
      expect(play.body).toMatchObject({ durationMs: 7000, expiresInSeconds: 300 });
      expect(play.body.url).toContain('https://s3.test/');
      await db.post.update({ where: { id: p.id }, data: { audience: 'PRIVATE' } });
      await api().post(`/v1/replies/${r.body.id}/play`).set(auth('quino')).expect(404);
      await api().post(`/v1/replies/${r.body.id}/play`).set(auth('olga')).expect(200); // la dueña del hilo sí
    });

    it('las respuestas y los likes suben la posición en "Para ti"', async () => {
      const cold = await mkPost('olga', { title: 'sin-nada' });
      const hot = await mkPost('olga', { title: 'con-interaccion' });
      await like('pablo', hot.id); await like('quino', hot.id); await reply('pablo', hot.id);
      const order = (await api().get('/v1/feed/discover?limit=50').expect(200)).body.items.map((i: any) => i.title);
      expect(order.indexOf('con-interaccion')).toBeLessThan(order.indexOf('sin-nada'));
      expect(cold.id).toBeDefined();
    });
  });

  describe('notificaciones (F09)', () => {
    let n = 0;
    const mkPost = (authorKey: string, over: Record<string, unknown> = {}) =>
      db.post.create({
        data: {
          authorId: ids[authorKey], title: `n${++n}`, audience: 'PUBLIC', status: 'READY', listenMode: 'UNLIMITED',
          audioKey: `audio/${ids[authorKey]}/n${n}.m4a`, durationMs: 5000, segmentsMs: [4000, 1000], ...over,
        } as any,
      });
    const inbox = async (as: string, q = '') => (await api().get(`/v1/notifications${q}`).set(auth(as)).expect(200)).body;
    const unread = async (as: string) => (await api().get('/v1/notifications/unread-count').set(auth(as)).expect(200)).body.count;
    const types = async (as: string) => (await inbox(as)).items.map((i: any) => i.type);

    beforeAll(async () => {
      for (const u of ['sol', 'tito', 'uma', 'vera']) await seedUser(u);
    });

    it('requiere sesión', async () => {
      await api().get('/v1/notifications').expect(401);
      await api().get('/v1/notifications/unread-count').expect(401);
      await api().post('/v1/notifications/read').expect(401);
    });

    it('seguir avisa una sola vez aunque se deje de seguir y se vuelva a seguir; seguirse a uno mismo no avisa', async () => {
      await api().post('/v1/users/sol/follow').set(auth('tito')).expect(200);
      await api().delete('/v1/users/sol/follow').set(auth('tito')).expect(204);
      await api().post('/v1/users/sol/follow').set(auth('tito')).expect(200);
      const items = (await inbox('sol')).items;
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ type: 'FOLLOW', read: false, actor: { username: 'tito' } });
      await api().post('/v1/users/sol/follow').set(auth('sol')).expect(400);
      expect(await db.notification.count({ where: { actorId: ids.sol, userId: ids.sol } })).toBe(0);
    });

    it('cuenta privada: la solicitud avisa y aceptarla avisa a quien la envió', async () => {
      await api().patch('/v1/users/me').set(auth('uma')).send({ isPrivate: true }).expect(200);
      await api().post('/v1/users/uma/follow').set(auth('vera')).expect(200);
      expect(await types('uma')).toEqual(['FOLLOW_REQUEST']);
      await api().post(`/v1/users/me/follow-requests/${ids.vera}/accept`).set(auth('uma')).expect(204);
      expect(await types('vera')).toEqual(['FOLLOW_ACCEPTED']);
    });

    it('me gusta: avisa a la autora con el título, una vez; no avisa si es propio', async () => {
      const p = await mkPost('sol');
      await api().post(`/v1/posts/${p.id}/like`).set(auth('tito')).expect(200);
      await api().post(`/v1/posts/${p.id}/like`).set(auth('tito')).expect(200); // repetido
      await api().delete(`/v1/posts/${p.id}/like`).set(auth('tito')).expect(200);
      await api().post(`/v1/posts/${p.id}/like`).set(auth('tito')).expect(200); // volver a dar
      await api().post(`/v1/posts/${p.id}/like`).set(auth('sol')).expect(200); // el propio
      const likes = (await inbox('sol')).items.filter((i: any) => i.type === 'LIKE');
      expect(likes).toHaveLength(1);
      expect(likes[0]).toMatchObject({ postId: p.id, postTitle: p.title, actor: { username: 'tito' } });
    });

    it('respuesta de voz: avisa a la autora de la publicación con el id de la respuesta', async () => {
      const p = await mkPost('sol');
      const a = await asset(ids.uma, { purpose: 'REPLY', durationMs: 4000 });
      const r = await api().post(`/v1/posts/${p.id}/replies`).set(auth('uma')).send({ assetId: a.id }).expect(201);
      const reply = (await inbox('sol')).items.find((i: any) => i.type === 'REPLY');
      expect(reply).toMatchObject({ postId: p.id, replyId: r.body.id, actor: { username: 'uma' } });
    });

    it('paginación con cursor, contador de no leídas y marcar como leídas (solo las propias)', async () => {
      const p = await mkPost('vera');
      // Un me gusta en cada publicación (si fueran en la misma se agruparían: ver «agrupación»).
      for (const u of ['sol', 'tito', 'uma']) await api().post(`/v1/posts/${(await mkPost('vera')).id}/like`).set(auth(u)).expect(200);
      expect(await unread('vera')).toBe(4); // FOLLOW_ACCEPTED no, ese fue a vera: 1 + 3 likes
      const first = await inbox('vera', '?limit=2');
      expect(first.items).toHaveLength(2);
      const second = await inbox('vera', `?limit=2&cursor=${first.nextCursor}`);
      expect(second.items).toHaveLength(2);
      expect(second.nextCursor).toBeNull();
      const all = [...first.items, ...second.items].map((i: any) => i.id);
      expect(new Set(all).size).toBe(4); // sin repetidos

      // Otra persona no puede marcar los avisos ajenos.
      await api().post('/v1/notifications/read').set(auth('tito')).send({ ids: [all[0]] }).expect(204);
      expect(await unread('vera')).toBe(4);
      await api().post('/v1/notifications/read').set(auth('vera')).send({ ids: [all[0]] }).expect(204);
      expect(await unread('vera')).toBe(3);
      await api().post('/v1/notifications/read').set(auth('vera')).send({}).expect(204);
      expect(await unread('vera')).toBe(0);
      expect((await inbox('vera')).items.every((i: any) => i.read)).toBe(true);
      await api().post('/v1/notifications/read').set(auth('vera')).send({ ids: ['no-es-uuid'] }).expect(400);
    });

    it('no avisa a quien bloqueó o silenció a esa persona, y oculta lo anterior si luego la bloquea', async () => {
      const p = await mkPost('tito');
      // tito silencia a vera: sus me gusta ya no le llegan.
      await api().post('/v1/users/vera/mute').set(auth('tito')).expect(204);
      await api().post(`/v1/posts/${p.id}/like`).set(auth('vera')).expect(200);
      expect((await inbox('tito')).items.filter((i: any) => i.postId === p.id)).toHaveLength(0);
      // uma da me gusta (llega) y luego tito la bloquea: desaparece de su bandeja y del contador.
      await api().post(`/v1/posts/${p.id}/like`).set(auth('uma')).expect(200);
      expect((await inbox('tito')).items.filter((i: any) => i.postId === p.id)).toHaveLength(1);
      const before = await unread('tito');
      await api().post('/v1/users/uma/block').set(auth('tito')).expect(204);
      expect((await inbox('tito')).items.filter((i: any) => i.postId === p.id)).toHaveLength(0);
      expect(await unread('tito')).toBe(before - 1);
      // Y bloqueada, ya no se le crean avisos nuevos.
      const q = await mkPost('tito');
      await api().post(`/v1/posts/${q.id}/like`).set(auth('uma')).expect(404);
      expect(await db.notification.count({ where: { postId: q.id } })).toBe(0);
    });

    it('un aviso de una publicación borrada deja de mostrarse', async () => {
      const p = await mkPost('sol');
      await api().post(`/v1/posts/${p.id}/like`).set(auth('uma')).expect(200);
      expect((await inbox('sol')).items.some((i: any) => i.postId === p.id)).toBe(true);
      await db.post.update({ where: { id: p.id }, data: { deletedAt: new Date() } });
      expect((await inbox('sol')).items.some((i: any) => i.postId === p.id)).toBe(false);
    });

    describe('dispositivos push', () => {
      const tokenA = 'a'.repeat(40);
      it('registrar, cambiar de dueño, borrar y validar', async () => {
        await api().post('/v1/notifications/devices').send({ token: tokenA, platform: 'ANDROID' }).expect(401);
        await api().post('/v1/notifications/devices').set(auth('sol')).send({ token: 'corto', platform: 'ANDROID' }).expect(400);
        await api().post('/v1/notifications/devices').set(auth('sol')).send({ token: tokenA, platform: 'WINDOWS' }).expect(400);
        await api().post('/v1/notifications/devices').set(auth('sol')).send({ token: tokenA, platform: 'ANDROID' }).expect(204);
        await api().post('/v1/notifications/devices').set(auth('sol')).send({ token: tokenA, platform: 'ANDROID' }).expect(204); // idempotente
        expect(await db.pushDevice.count({ where: { token: tokenA } })).toBe(1);
        // Otra persona inicia sesión en el mismo dispositivo: el token pasa a ella.
        await api().post('/v1/notifications/devices').set(auth('tito')).send({ token: tokenA, platform: 'ANDROID' }).expect(204);
        expect((await db.pushDevice.findUniqueOrThrow({ where: { token: tokenA } })).userId).toBe(ids.tito);
        // Quien no es dueño no puede borrarlo.
        await api().delete(`/v1/notifications/devices?token=${tokenA}`).set(auth('sol')).expect(204);
        expect(await db.pushDevice.count({ where: { token: tokenA } })).toBe(1);
        await api().delete(`/v1/notifications/devices?token=${tokenA}`).set(auth('tito')).expect(204);
        expect(await db.pushDevice.count({ where: { token: tokenA } })).toBe(0);
      });

      it('conserva como máximo 10 dispositivos por persona (los más recientes)', async () => {
        for (let i = 0; i < 12; i++) {
          await api().post('/v1/notifications/devices').set(auth('vera'))
            .send({ token: `dev-${String(i).padStart(2, '0')}-${'x'.repeat(30)}`, platform: 'IOS' }).expect(204);
        }
        expect(await db.pushDevice.count({ where: { userId: ids.vera } })).toBe(10);
        expect(await db.pushDevice.count({ where: { token: { startsWith: 'dev-11' } } })).toBe(1);
        expect(await db.pushDevice.count({ where: { token: { startsWith: 'dev-00' } } })).toBe(0);
      });
    });
  });
  describe('chats de voz (F09)', () => {
    const open = async (as: string, to: string) => (await api().post('/v1/conversations').set(auth(as)).send({ username: to }).expect(200)).body;
    const msgAsset = (as: string, over: Record<string, unknown> = {}) => asset(ids[as], { purpose: 'MESSAGE', durationMs: 3000, ...over });
    const say = async (as: string, conv: string, over: Record<string, unknown> = {}) => {
      const a = await msgAsset(as, over);
      return api().post(`/v1/conversations/${conv}/messages`).set(auth(as)).send({ assetId: a.id });
    };
    const chatUnread = async (as: string) => (await api().get('/v1/conversations/unread-count').set(auth(as)).expect(200)).body.count;

    beforeAll(async () => {
      for (const u of ['cora', 'dani', 'eli', 'fer']) await seedUser(u);
      // Que se sigan entre sí: estos tests son del chat normal (las solicitudes tienen su propio bloque).
      const us = ['cora', 'dani', 'eli', 'fer'];
      for (const x of us) for (const y of us) if (x !== y) await db.follow.create({ data: { followerId: ids[x], followingId: ids[y], status: 'ACCEPTED' } });
    });

    it('requiere sesión', async () => {
      await api().get('/v1/conversations').expect(401);
      await api().post('/v1/conversations').send({ username: 'dani' }).expect(401);
      await api().get('/v1/conversations/unread-count').expect(401);
    });

    it('abrir es idempotente desde ambos lados; no con uno mismo ni con quien no existe', async () => {
      const a = await open('cora', 'dani');
      const b = await open('dani', 'cora');
      expect(a.id).toBe(b.id);
      expect(a.with.username).toBe('dani');
      await api().post('/v1/conversations').set(auth('cora')).send({ username: 'cora' }).expect(400);
      await api().post('/v1/conversations').set(auth('cora')).send({ username: 'nadie-aqui' }).expect(404);
      expect(await db.conversation.count({ where: { OR: [{ userAId: ids.cora }, { userBId: ids.cora }] } })).toBe(1);
    });

    it('enviar: solo audio propio, MESSAGE y procesado; uno por audio; solo participantes', async () => {
      const c = await open('cora', 'dani');
      const ok = await say('cora', c.id);
      expect(ok.status).toBe(201);
      expect(ok.body).toMatchObject({ mine: true, durationMs: 3000 });
      expect(JSON.stringify(ok.body)).not.toMatch(/audioKey|audio\//);

      const reused = await db.message.findFirstOrThrow({ where: { conversationId: c.id } });
      await api().post(`/v1/conversations/${c.id}/messages`).set(auth('cora')).send({ assetId: reused.assetId }).expect(400);
      // De otra persona, de otro propósito o sin procesar.
      const alien = await msgAsset('dani');
      await api().post(`/v1/conversations/${c.id}/messages`).set(auth('cora')).send({ assetId: alien.id }).expect(400);
      const post = await asset(ids.cora, { purpose: 'POST' });
      await api().post(`/v1/conversations/${c.id}/messages`).set(auth('cora')).send({ assetId: post.id }).expect(400);
      const raw = await msgAsset('cora', { status: 'PROCESSING' });
      await api().post(`/v1/conversations/${c.id}/messages`).set(auth('cora')).send({ assetId: raw.id }).expect(400);
      // Una tercera persona ni la ve.
      await say('eli', c.id).then((r) => expect(r.status).toBe(404));
      await api().get(`/v1/conversations/${c.id}/messages`).set(auth('eli')).expect(404);
    });

    it('no leídos por persona: enviar no cuenta para quien envía; leer lo deja en cero', async () => {
      const c = await open('cora', 'dani');
      const before = await chatUnread('dani');
      await say('cora', c.id).then((r) => expect(r.status).toBe(201));
      await say('cora', c.id);
      expect(await chatUnread('dani')).toBe(before + 2);
      const list = (await api().get('/v1/conversations').set(auth('dani')).expect(200)).body.items;
      const mine = list.find((i: any) => i.id === c.id);
      expect(mine).toMatchObject({ unread: before + 2, with: { username: 'cora' }, lastMessage: { mine: false } });
      expect((await api().get('/v1/conversations').set(auth('cora')).expect(200)).body.items.find((i: any) => i.id === c.id).unread).toBe(0);
      await api().post(`/v1/conversations/${c.id}/read`).set(auth('dani')).expect(204);
      await api().post(`/v1/conversations/${c.id}/read`).set(auth('dani')).expect(204); // idempotente
      expect(await chatUnread('dani')).toBe(0);
      await api().post(`/v1/conversations/${c.id}/read`).set(auth('eli')).expect(404);
    });

    it('la lista solo trae conversaciones con mensajes y la pagina por cursor', async () => {
      await open('cora', 'fer'); // sin mensajes
      expect((await api().get('/v1/conversations').set(auth('cora')).expect(200)).body.items.map((i: any) => i.with.username)).not.toContain('fer');
      const c2 = await open('cora', 'eli');
      await say('eli', c2.id);
      const p1 = (await api().get('/v1/conversations?limit=1').set(auth('cora')).expect(200)).body;
      expect(p1.items).toHaveLength(1);
      expect(p1.items[0].with.username).toBe('eli'); // la más reciente
      const p2 = (await api().get(`/v1/conversations?limit=1&cursor=${p1.nextCursor}`).set(auth('cora')).expect(200)).body;
      expect(p2.items[0].with.username).toBe('dani');
      expect(p2.nextCursor).toBeNull();
    });

    it('mensajes: más nuevos primero, paginados; borrar solo el propio y deja de verse', async () => {
      const c = await open('cora', 'dani');
      const all = (await api().get(`/v1/conversations/${c.id}/messages`).set(auth('cora')).expect(200)).body;
      const created = all.items.map((m: any) => m.createdAt);
      expect([...created].sort().reverse()).toEqual(created);
      const p1 = (await api().get(`/v1/conversations/${c.id}/messages?limit=2`).set(auth('cora')).expect(200)).body;
      expect(p1.items).toHaveLength(2);
      const p2 = (await api().get(`/v1/conversations/${c.id}/messages?limit=2&cursor=${p1.nextCursor}`).set(auth('cora')).expect(200)).body;
      expect(p2.items.map((m: any) => m.id)).not.toEqual(expect.arrayContaining(p1.items.map((m: any) => m.id)));

      const target = all.items.find((m: any) => m.mine);
      await api().delete(`/v1/messages/${target.id}`).set(auth('dani')).expect(403);
      await api().delete(`/v1/messages/${target.id}`).set(auth('cora')).expect(204);
      await api().delete(`/v1/messages/${target.id}`).set(auth('cora')).expect(404);
      const after = (await api().get(`/v1/conversations/${c.id}/messages`).set(auth('dani')).expect(200)).body.items;
      expect(after.map((m: any) => m.id)).not.toContain(target.id);
    });

    it('reproducir: URL firmada solo para las dos personas', async () => {
      const c = await open('cora', 'dani');
      const sent = (await say('cora', c.id)).body;
      const r = await api().post(`/v1/messages/${sent.id}/play`).set(auth('dani')).expect(200);
      expect(r.body).toMatchObject({ durationMs: 3000, expiresInSeconds: 300 });
      expect(r.body.url).toContain('sig=');
      await api().post(`/v1/messages/${sent.id}/play`).set(auth('cora')).expect(200);
      await api().post(`/v1/messages/${sent.id}/play`).set(auth('eli')).expect(404);
    });

    it('bloquear corta el chat en ambos sentidos: no se envía, no se lista, no se oye', async () => {
      const c = await open('eli', 'fer');
      const sent = (await say('fer', c.id)).body;
      await api().post('/v1/users/fer/block').set(auth('eli')).expect(204);
      expect((await say('fer', c.id)).status).toBe(403);
      expect((await say('eli', c.id)).status).toBe(403);
      await api().post('/v1/conversations').set(auth('fer')).send({ username: 'eli' }).expect(404);
      await api().get(`/v1/conversations/${c.id}/messages`).set(auth('eli')).expect(404);
      await api().post(`/v1/messages/${sent.id}/play`).set(auth('eli')).expect(404);
      expect((await api().get('/v1/conversations').set(auth('eli')).expect(200)).body.items.map((i: any) => i.id)).not.toContain(c.id);
      expect((await api().get('/v1/conversations').set(auth('fer')).expect(200)).body.items.map((i: any) => i.id)).not.toContain(c.id);
      expect(await chatUnread('eli')).toBe(0);
      await api().delete('/v1/users/fer/block').set(auth('eli')).expect(204);
    });

    it('límite diario de mensajes', async () => {
      const c = await open('dani', 'fer');
      const startOfDay = new Date();
      startOfDay.setUTCHours(0, 0, 0, 0);
      const base = await db.message.count({ where: { senderId: ids.dani, createdAt: { gte: startOfDay } } });
      const left = 300 - base;
      const a = await asset(ids.dani, { purpose: 'MESSAGE' });
      const rows = Array.from({ length: left }, (_, i) => i);
      for (const i of rows) {
        const x = await asset(ids.dani, { purpose: 'MESSAGE' });
        await db.message.create({ data: { conversationId: c.id, senderId: ids.dani, assetId: x.id, audioKey: x.key!, durationMs: 1000 } });
        void i;
      }
      await api().post(`/v1/conversations/${c.id}/messages`).set(auth('dani')).send({ assetId: a.id }).expect(429);
    });
  });

  describe('páginas web de los correos', () => {
    it('verify-email y reset-password sirven HTML sin gastar el token y con cabeceras seguras', async () => {
      for (const path of ['/verify-email', '/reset-password']) {
        const r = await api().get(`${path}?token=${'x'.repeat(32)}`).expect(200);
        expect(r.headers['content-type']).toMatch(/text\/html/);
        expect(r.headers['cache-control']).toBe('no-store');
        expect(r.headers['content-security-policy']).toContain("default-src 'none'");
        expect(r.text).toContain('/v1/auth/' + path.slice(1));
        expect(r.text).not.toContain('x'.repeat(32)); // el token no se refleja en la página
      }
    });
  });

  describe('observabilidad (F00.07)', () => {
    it('cada respuesta lleva x-request-id y se respeta el que llega bien formado', async () => {
      const a = await api().get('/v1/health').expect(200);
      expect(a.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
      const b = await api().get('/v1/health').set('x-request-id', 'proxy-id-12345').expect(200);
      expect(b.headers['x-request-id']).toBe('proxy-id-12345');
      const c = await api().get('/v1/auth/me').expect(401);
      expect(c.headers['x-request-id']).toBeDefined(); // también en los errores
    });
  });
  describe('hilos y me gusta en respuestas', () => {
    let n = 0;
    const mkPost = (authorKey: string) =>
      db.post.create({
        data: {
          authorId: ids[authorKey], title: `h${++n}`, audience: 'PUBLIC', status: 'READY', listenMode: 'UNLIMITED',
          audioKey: `audio/${ids[authorKey]}/h${n}.m4a`, durationMs: 5000, segmentsMs: [4000, 1000],
        } as any,
      });
    const rAsset = (as: string) => asset(ids[as], { purpose: 'REPLY', durationMs: 3000 });
    const top = async (as: string, postId: string) =>
      (await api().post(`/v1/posts/${postId}/replies`).set(auth(as)).send({ assetId: (await rAsset(as)).id }).expect(201)).body;
    const sub = async (as: string, replyId: string, status = 201) =>
      api().post(`/v1/replies/${replyId}/replies`).set(auth(as)).send({ assetId: (await rAsset(as)).id }).expect(status);
    const list = async (as: string, postId: string) => (await api().get(`/v1/posts/${postId}/replies`).set(auth(as)).expect(200)).body.items;
    const thread = async (as: string, replyId: string) => (await api().get(`/v1/replies/${replyId}/replies`).set(auth(as)).expect(200)).body;
    const postCount = async (id: string) => (await db.post.findUniqueOrThrow({ where: { id } })).replyCount;

    beforeAll(async () => {
      for (const u of ['gala', 'hugo', 'irma', 'jaime']) await seedUser(u);
    });

    it('responder a una respuesta: cuelga de ella, la lista principal no la trae y los contadores suman', async () => {
      const p = await mkPost('gala');
      const r1 = await top('hugo', p.id);
      expect(r1).toMatchObject({ parentId: null, depth: 0, counts: { likes: 0, replies: 0 }, viewer: { liked: false } });
      const c1 = (await sub('irma', r1.id)).body;
      expect(c1).toMatchObject({ parentId: r1.id, depth: 1 });
      // Contestar a una del hilo anida un nivel más.
      const c2 = (await sub('jaime', c1.id)).body;
      expect(c2).toMatchObject({ parentId: c1.id, depth: 2 });
      const items = await list('gala', p.id);
      expect(items.map((r: any) => r.id)).toEqual([r1.id]);
      expect(items[0].counts.replies).toBe(1); // directas
      expect((await thread('gala', r1.id)).items.map((r: any) => r.id)).toEqual([c1.id]);
      const t1 = await thread('gala', c1.id);
      expect(t1.items.map((r: any) => r.id)).toEqual([c2.id]);
      expect((await db.reply.findUniqueOrThrow({ where: { id: c1.id } })).childCount).toBe(1);
      expect(await postCount(p.id)).toBe(3); // la publicación cuenta todas
    });

    it('al llegar a la profundidad máxima se contesta como hermana, no más abajo', async () => {
      const p = await mkPost('gala');
      let cur = await top('hugo', p.id);
      for (let d = 1; d <= 4; d++) cur = (await sub('irma', cur.id)).body;
      expect(cur.depth).toBe(4);
      const parent = cur.parentId;
      const sibling = (await sub('jaime', cur.id)).body;
      expect(sibling).toMatchObject({ depth: 4, parentId: parent });
      expect((await thread('gala', parent)).items.map((r: any) => r.id)).toEqual([cur.id, sibling.id]);
    });

    it('el hilo se pagina por cursor', async () => {
      const p = await mkPost('gala');
      const r1 = await top('hugo', p.id);
      const ids3 = [];
      for (const u of ['irma', 'jaime', 'gala']) ids3.push((await sub(u, r1.id)).body.id);
      const p1 = (await api().get(`/v1/replies/${r1.id}/replies?limit=2`).set(auth('hugo')).expect(200)).body;
      expect(p1.items.map((r: any) => r.id)).toEqual(ids3.slice(0, 2));
      const p2 = (await api().get(`/v1/replies/${r1.id}/replies?limit=2&cursor=${p1.nextCursor}`).set(auth('hugo')).expect(200)).body;
      expect(p2.items.map((r: any) => r.id)).toEqual(ids3.slice(2));
      expect(p2.nextCursor).toBeNull();
    });

    it('orden «top»: más gustadas primero, con empate cronológico y paginado; sort inválido → 400', async () => {
      const p = await mkPost('gala');
      const a = await top('hugo', p.id);
      const b = await top('irma', p.id);
      const c = await top('jaime', p.id);
      await api().post(`/v1/replies/${c.id}/like`).set(auth('hugo')).expect(200);
      await api().post(`/v1/replies/${c.id}/like`).set(auth('irma')).expect(200);
      await api().post(`/v1/replies/${b.id}/like`).set(auth('hugo')).expect(200);
      const q = async (extra = '') => (await api().get(`/v1/posts/${p.id}/replies?sort=top${extra}`).set(auth('gala')).expect(200)).body;
      expect((await q()).items.map((r: any) => r.id)).toEqual([c.id, b.id, a.id]);
      expect((await list('gala', p.id)).map((r: any) => r.id)).toEqual([a.id, b.id, c.id]); // por defecto cronológico
      const p1 = await q('&limit=2');
      expect(p1.items.map((r: any) => r.id)).toEqual([c.id, b.id]);
      expect((await q(`&limit=2&cursor=${p1.nextCursor}`)).items.map((r: any) => r.id)).toEqual([a.id]);
      await api().get(`/v1/posts/${p.id}/replies?sort=zzz`).set(auth('gala')).expect(400);
    });

    it('contexto de una respuesta: ella, la que contestaba y la publicación; 404 si no se ve', async () => {
      const p = await mkPost('gala');
      const r1 = await top('hugo', p.id);
      const c1 = (await sub('irma', r1.id)).body;
      const ctx = (await api().get(`/v1/replies/${c1.id}`).set(auth('jaime')).expect(200)).body;
      expect(ctx.reply).toMatchObject({ id: c1.id, depth: 1 });
      expect(ctx.parent).toMatchObject({ id: r1.id });
      expect(ctx.post).toMatchObject({ id: p.id, title: p.title });
      expect((await api().get(`/v1/replies/${r1.id}`).set(auth('jaime')).expect(200)).body.parent).toBeNull();
      await api().get('/v1/replies/00000000-0000-4000-8000-000000000000').set(auth('jaime')).expect(404);
      await api().get(`/v1/replies/${c1.id}`).expect(401);
    });

    it('avisa a quien se contestó y al autor del hilo, una vez cada uno', async () => {
      const p = await mkPost('gala');
      const r1 = await top('hugo', p.id);
      const c = (await sub('irma', r1.id)).body;
      const inbox = async (as: string) => (await api().get('/v1/notifications').set(auth(as)).expect(200)).body.items;
      expect((await inbox('hugo')).filter((x: any) => x.replyId === c.id)).toHaveLength(1);
      expect((await inbox('gala')).filter((x: any) => x.replyId === c.id)).toHaveLength(1);
      // Si quien contesta es el autor de la publicación, no se avisa a sí mismo.
      const own = (await sub('gala', r1.id)).body;
      expect((await inbox('gala')).filter((x: any) => x.replyId === own.id)).toHaveLength(0);
      expect((await inbox('hugo')).filter((x: any) => x.replyId === own.id)).toHaveLength(1);
    });

    it('visibilidad: respuesta ajena inexistente, borrada o de alguien bloqueado → 404', async () => {
      const p = await mkPost('gala');
      const r1 = await top('hugo', p.id);
      await sub('irma', '00000000-0000-4000-8000-000000000000', 404);
      await api().get('/v1/replies/00000000-0000-4000-8000-000000000000/replies').set(auth('irma')).expect(404);
      await api().post('/v1/users/hugo/block').set(auth('jaime')).expect(204);
      await sub('jaime', r1.id, 404);
      await api().post(`/v1/replies/${r1.id}/like`).set(auth('jaime')).expect(404);
      await api().delete('/v1/users/hugo/block').set(auth('jaime')).expect(204);
    });

    it('me gusta en una respuesta: idempotente, contador real, viewer.liked y un solo aviso', async () => {
      const p = await mkPost('gala');
      const r1 = await top('hugo', p.id);
      await api().post(`/v1/replies/${r1.id}/like`).expect(401);
      expect((await api().post(`/v1/replies/${r1.id}/like`).set(auth('irma')).expect(200)).body).toEqual({ liked: true, likes: 1 });
      expect((await api().post(`/v1/replies/${r1.id}/like`).set(auth('irma')).expect(200)).body.likes).toBe(1); // repetido
      await Promise.all(['jaime', 'gala'].map((u) => api().post(`/v1/replies/${r1.id}/like`).set(auth(u)).expect(200)));
      expect((await db.reply.findUniqueOrThrow({ where: { id: r1.id } })).likeCount).toBe(3);
      const asIrma = (await list('irma', p.id))[0];
      expect(asIrma).toMatchObject({ counts: { likes: 3 }, viewer: { liked: true } });
      expect((await list('hugo', p.id))[0].viewer.liked).toBe(false);
      expect((await api().delete(`/v1/replies/${r1.id}/like`).set(auth('irma')).expect(200)).body).toEqual({ liked: false, likes: 2 });
      expect((await api().delete(`/v1/replies/${r1.id}/like`).set(auth('irma')).expect(200)).body.likes).toBe(2); // repetido
      // Quitar y volver a dar no repite el aviso; darse like a uno mismo no avisa.
      await api().post(`/v1/replies/${r1.id}/like`).set(auth('irma')).expect(200);
      await api().post(`/v1/replies/${r1.id}/like`).set(auth('hugo')).expect(200);
      const likesNotif = (await api().get('/v1/notifications').set(auth('hugo')).expect(200)).body.items
        .filter((x: any) => x.type === 'REPLY_LIKE' && x.replyId === r1.id);
      // Los tres me gusta de la misma respuesta salen agrupados (F10.13): irma, jaime y gala (no hugo).
      expect(likesNotif).toHaveLength(1);
      expect(likesNotif[0].count).toBe(3);
      expect(new Set(likesNotif[0].actors.map((x: any) => x.username))).toEqual(new Set(['irma', 'jaime', 'gala']));
    });

    it('borrar una respuesta principal se lleva su hilo y ajusta los contadores', async () => {
      const p = await mkPost('gala');
      const r1 = await top('hugo', p.id);
      const c1 = (await sub('irma', r1.id)).body;
      await sub('jaime', r1.id);
      expect(await postCount(p.id)).toBe(3);
      // Borrar una del hilo: solo esa.
      await api().delete(`/v1/replies/${c1.id}`).set(auth('irma')).expect(204);
      expect(await postCount(p.id)).toBe(2);
      expect((await list('gala', p.id))[0].counts.replies).toBe(1);
      await api().delete(`/v1/replies/${r1.id}`).set(auth('hugo')).expect(204);
      expect(await postCount(p.id)).toBe(0);
      expect(await list('gala', p.id)).toEqual([]);
      await api().get(`/v1/replies/${r1.id}/replies`).set(auth('gala')).expect(404);
    });

    it('borrar una respuesta se lleva todo su subárbol, a cualquier profundidad', async () => {
      const p = await mkPost('gala');
      const r1 = await top('hugo', p.id);
      const c1 = (await sub('irma', r1.id)).body;
      const c2 = (await sub('jaime', c1.id)).body;
      await sub('gala', c2.id);
      const other = (await sub('irma', r1.id)).body;
      expect(await postCount(p.id)).toBe(5);
      await api().delete(`/v1/replies/${c1.id}`).set(auth('irma')).expect(204);
      // c1, c2 y la nieta se van; r1 y su otra hija se quedan.
      expect(await postCount(p.id)).toBe(2);
      expect((await db.reply.findUniqueOrThrow({ where: { id: r1.id } })).childCount).toBe(1);
      expect((await thread('hugo', r1.id)).items.map((r: any) => r.id)).toEqual([other.id]);
      await api().get(`/v1/replies/${c2.id}/replies`).set(auth('hugo')).expect(404);
    });

    it('reproducir una respuesta del hilo sigue pidiendo URL firmada', async () => {
      const p = await mkPost('gala');
      const r1 = await top('hugo', p.id);
      const c = (await sub('irma', r1.id)).body;
      const r = await api().post(`/v1/replies/${c.id}/play`).set(auth('hugo')).expect(200);
      expect(r.body.url).toContain('sig=');
    });
  });
  describe('denuncias y moderación', () => {
    let n = 0;
    const staff = async (name: string, role: 'MODERATOR' | 'ADMIN') => {
      await seedUser(name);
      await db.user.update({ where: { id: ids[name] }, data: { role } });
      tokens[name] = app.get(JwtService).sign({ sub: ids[name], role });
    };
    const mkPost = (authorKey: string, over: Record<string, unknown> = {}) =>
      db.post.create({
        data: {
          authorId: ids[authorKey], title: `m${++n}`, audience: 'PUBLIC', status: 'READY', listenMode: 'UNLIMITED',
          audioKey: `audio/${ids[authorKey]}/m${n}.m4a`, durationMs: 5000, segmentsMs: [4000, 1000], ...over,
        } as any,
      });
    const report = (as: string, targetType: string, targetId: string, reason = 'SPAM', extra: Record<string, unknown> = {}) =>
      api().post('/v1/reports').set(auth(as)).send({ targetType, targetId, reason, ...extra });
    /** Toda la cola (sigue los cursores): es la más antigua primero y hay denuncias de otras pruebas. */
    const queue = async (as: string, q = 'status=OPEN') => {
      const all: any[] = [];
      let cursor: string | null = null;
      do {
        const page: any = (await api().get(`/v1/admin/reports?${q}&limit=50${cursor ? `&cursor=${cursor}` : ''}`).set(auth(as)).expect(200)).body;
        all.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      return all;
    };
    const resolve = (as: string, id: string, action: string, note?: string) =>
      api().post(`/v1/admin/reports/${id}/resolve`).set(auth(as)).send({ action, note });

    beforeAll(async () => {
      for (const u of ['abel', 'berta', 'carlos', 'diana']) await seedUser(u);
      await staff('mod', 'MODERATOR');
      await staff('boss', 'ADMIN');
    });

    it('requiere sesión y valida el cuerpo', async () => {
      await api().post('/v1/reports').send({}).expect(401);
      const p = await mkPost('abel');
      await report('berta', 'POST', p.id, 'NOPE').expect(400);
      await report('berta', 'COSA', p.id).expect(400);
      await report('berta', 'POST', 'no-es-uuid').expect(400);
      await report('berta', 'POST', p.id, 'OTHER', { details: 'x'.repeat(501) }).expect(400);
    });

    it('denunciar una publicación: idempotente, no la propia, no la que no se ve', async () => {
      const p = await mkPost('abel');
      const a = (await report('berta', 'POST', p.id, 'SPAM', { details: 'publicidad' }).expect(200)).body;
      expect(a.status).toBe('OPEN');
      const b = (await report('berta', 'POST', p.id, 'HATE').expect(200)).body;
      expect(b.id).toBe(a.id); // la misma denuncia, no una nueva
      expect(await db.report.count({ where: { reporterId: ids.berta, targetId: p.id } })).toBe(1);
      await report('abel', 'POST', p.id).expect(400); // la propia
      const hidden = await mkPost('abel', { audience: 'FOLLOWERS' });
      await report('berta', 'POST', hidden.id).expect(404); // no la puede ver
      await report('berta', 'POST', '00000000-0000-4000-8000-000000000000').expect(404);
    });

    it('denunciar respuestas, mensajes y personas', async () => {
      const p = await mkPost('abel');
      const ra = await asset(ids.carlos, { purpose: 'REPLY', durationMs: 3000 });
      const reply = (await api().post(`/v1/posts/${p.id}/replies`).set(auth('carlos')).send({ assetId: ra.id }).expect(201)).body;
      await report('berta', 'REPLY', reply.id, 'HARASSMENT').expect(200);
      await report('carlos', 'REPLY', reply.id).expect(400);
      // Mensaje: solo quien está en la conversación.
      const conv = (await api().post('/v1/conversations').set(auth('carlos')).send({ username: 'diana' }).expect(200)).body;
      const ma = await asset(ids.carlos, { purpose: 'MESSAGE', durationMs: 2000 });
      const msg = (await api().post(`/v1/conversations/${conv.id}/messages`).set(auth('carlos')).send({ assetId: ma.id }).expect(201)).body;
      await report('diana', 'MESSAGE', msg.id, 'HARASSMENT').expect(200);
      await report('berta', 'MESSAGE', msg.id).expect(404); // ajeno a su chat
      await report('carlos', 'MESSAGE', msg.id).expect(400);
      // Aunque la víctima bloquee después, sigue pudiendo denunciar.
      await api().post('/v1/users/carlos/block').set(auth('diana')).expect(204);
      await report('diana', 'USER', ids.carlos, 'HARASSMENT').expect(200);
      await api().delete('/v1/users/carlos/block').set(auth('diana')).expect(204);
      await report('diana', 'USER', ids.diana).expect(400);
    });

    it('límite diario de denuncias', async () => {
      await seedUser('spammer');
      await db.report.createMany({
        data: Array.from({ length: 20 }, (_, i) => ({ reporterId: ids.spammer, targetType: 'USER' as const, targetId: `00000000-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`, targetOwnerId: ids.abel, reason: 'SPAM' as const })),
      });
      const p = await mkPost('abel');
      await report('spammer', 'POST', p.id).expect(429);
    });

    it('el panel y la API de moderación son solo del equipo', async () => {
      await api().get('/v1/admin/reports').expect(401);
      await api().get('/v1/admin/reports').set(auth('berta')).expect(403);
      await api().get('/v1/admin/reports/00000000-0000-4000-8000-000000000000').set(auth('berta')).expect(403);
      await api().post('/v1/admin/reports/00000000-0000-4000-8000-000000000000/resolve').set(auth('berta')).send({ action: 'DISMISS' }).expect(403);
      const page = await api().get('/admin').expect(200); // la página en sí es pública; los datos no
      expect(page.headers['content-type']).toMatch(/text\/html/);
      expect(page.headers['content-security-policy']).toContain("default-src 'none'");
    });

    it('la cola lista, el detalle trae el audio y descartar cierra todas las de lo mismo', async () => {
      const p = await mkPost('diana');
      const r1 = (await report('abel', 'POST', p.id, 'SPAM').expect(200)).body;
      await report('berta', 'POST', p.id, 'HATE').expect(200);
      const open = (await queue('mod')).filter((x: any) => x.targetId === p.id);
      expect(open).toHaveLength(2);
      expect(open[0]).toMatchObject({ targetType: 'POST', openReportsOnTarget: 2, owner: { username: 'diana' } });
      const d = (await api().get(`/v1/admin/reports/${r1.id}`).set(auth('mod')).expect(200)).body;
      expect(d.target).toMatchObject({ type: 'POST', title: p.title, exists: true });
      expect(d.previewUrl).toContain('sig=');
      expect(d.others).toHaveLength(1);
      expect((await resolve('mod', r1.id, 'DISMISS', 'no incumple').expect(200)).body.status).toBe('DISMISSED');
      expect((await queue('mod')).filter((x: any) => x.targetId === p.id)).toHaveLength(0);
      expect((await queue('mod', 'status=DISMISSED')).filter((x: any) => x.targetId === p.id)).toHaveLength(2);
      await resolve('mod', r1.id, 'DISMISS').expect(409); // ya resuelta
      expect(await db.moderationAction.count({ where: { reportId: r1.id, action: 'DISMISS' } })).toBe(1);
      await api().get('/v1/admin/reports?status=ZZZ').set(auth('mod')).expect(400);
    });

    it('retirar contenido: la publicación deja de verse; la respuesta ajusta contadores', async () => {
      const p = await mkPost('abel');
      const r = (await report('berta', 'POST', p.id, 'SEXUAL').expect(200)).body;
      await api().get(`/v1/posts/${p.id}`).set(auth('carlos')).expect(200);
      expect((await resolve('mod', r.id, 'REMOVE_CONTENT').expect(200)).body.status).toBe('ACTIONED');
      await api().get(`/v1/posts/${p.id}`).set(auth('carlos')).expect(404);

      const p2 = await mkPost('abel');
      // Alta directa (los límites por minuto de la API ya se agotan en esta tanda de pruebas).
      const mkReply = async (authorKey: string, parentId?: string) => {
        const a = await asset(ids[authorKey], { purpose: 'REPLY', durationMs: 3000 });
        const r = await db.reply.create({ data: { postId: p2.id, authorId: ids[authorKey], assetId: a.id, audioKey: a.key!, durationMs: 3000, parentId: parentId ?? null, depth: parentId ? 1 : 0 } });
        await db.post.update({ where: { id: p2.id }, data: { replyCount: { increment: 1 } } });
        if (parentId) await db.reply.update({ where: { id: parentId }, data: { childCount: { increment: 1 } } });
        return r;
      };
      const reply = await mkReply('carlos');
      await mkReply('diana', reply.id);
      expect((await db.post.findUniqueOrThrow({ where: { id: p2.id } })).replyCount).toBe(2);
      const rr = (await report('berta', 'REPLY', reply.id, 'HATE').expect(200)).body;
      await resolve('mod', rr.id, 'REMOVE_CONTENT').expect(200);
      expect((await db.post.findUniqueOrThrow({ where: { id: p2.id } })).replyCount).toBe(0); // la respuesta y su hilo
      expect((await api().get(`/v1/posts/${p2.id}/replies`).set(auth('abel')).expect(200)).body.items).toEqual([]);

      // Mensaje retirado: el otro lado deja de verlo.
      const conv = (await api().post('/v1/conversations').set(auth('berta')).send({ username: 'abel' }).expect(200)).body;
      const ma = await asset(ids.berta, { purpose: 'MESSAGE', durationMs: 2000 });
      const msg = (await api().post(`/v1/conversations/${conv.id}/messages`).set(auth('berta')).send({ assetId: ma.id }).expect(201)).body;
      const mr = (await report('abel', 'MESSAGE', msg.id, 'HARASSMENT').expect(200)).body;
      await resolve('mod', mr.id, 'REMOVE_CONTENT').expect(200);
      expect((await api().get(`/v1/conversations/${conv.id}/messages`).set(auth('abel')).expect(200)).body.items).toEqual([]);
    });

    it('oír un mensaje privado exige justificación y queda auditado', async () => {
      const conv = (await api().post('/v1/conversations').set(auth('berta')).send({ username: 'abel' }).expect(200)).body;
      const ma = await asset(ids.berta, { purpose: 'MESSAGE', durationMs: 2000 });
      const msg = (await api().post(`/v1/conversations/${conv.id}/messages`).set(auth('berta')).send({ assetId: ma.id }).expect(201)).body;
      const r = (await report('abel', 'MESSAGE', msg.id, 'HARASSMENT').expect(200)).body;
      const d = (await api().get(`/v1/admin/reports/${r.id}`).set(auth('mod')).expect(200)).body;
      expect(d.previewUrl).toBeNull(); // el detalle no entrega el audio privado
      expect(d.privateAudio).toBe(true);
      const access = (j?: unknown) => api().post(`/v1/admin/reports/${r.id}/access`).set(auth('mod')).send(j === undefined ? {} : { justification: j });
      await access().expect(400);
      await access('corto').expect(400);
      await api().post(`/v1/admin/reports/${r.id}/access`).set(auth('berta')).send({ justification: 'quiero curiosear el chat de otros' }).expect(403);
      expect(await db.moderationAction.count({ where: { reportId: r.id, action: 'ACCESS_PRIVATE_CONTENT' } })).toBe(0);
      const ok = (await access('Denuncia por acoso; compruebo si hay amenazas').expect(200)).body;
      expect(ok.previewUrl).toContain('sig=');
      const logged = await db.moderationAction.findMany({ where: { reportId: r.id, action: 'ACCESS_PRIVATE_CONTENT' } });
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({ moderatorId: ids.mod, targetType: 'MESSAGE', targetId: msg.id, note: 'Denuncia por acoso; compruebo si hay amenazas' });
      await access('Segunda escucha, otra vez justificada').expect(200);
      expect(await db.moderationAction.count({ where: { reportId: r.id, action: 'ACCESS_PRIVATE_CONTENT' } })).toBe(2); // cada escucha cuenta
      // Solo mensajes, y solo mientras la denuncia está abierta.
      const pr = (await report('abel', 'POST', (await mkPost('diana')).id, 'SPAM').expect(200)).body;
      await api().post(`/v1/admin/reports/${pr.id}/access`).set(auth('mod')).send({ justification: 'una justificación larga y válida' }).expect(400);
      await resolve('mod', r.id, 'DISMISS').expect(200);
      await access('Con la denuncia ya cerrada, de nuevo').expect(409);
    });

    it('retirar contenido no vale para personas', async () => {
      const r = (await report('berta', 'USER', ids.abel, 'OTHER').expect(200)).body;
      await resolve('mod', r.id, 'REMOVE_CONTENT').expect(400);
      await resolve('mod', r.id, 'PIRATEAR').expect(400);
    });

    it('suspender: solo administradores; cierra sesiones, oculta todo y el login lo explica; restaurar lo devuelve', async () => {
      const bcrypt = require('bcryptjs');
      const u = await db.user.create({ data: { email: 'troll@test.com', username: 'troll', passwordHash: await bcrypt.hash('secreto123', 4), termsAcceptedAt: new Date() } });
      ids.troll = u.id;
      tokens.troll = app.get(JwtService).sign({ sub: u.id, role: 'USER' });
      const p = await mkPost('troll');
      const login = await api().post('/v1/auth/login').send({ identifier: 'troll', password: 'secreto123' }).expect(200);
      const r = (await report('berta', 'POST', p.id, 'HARASSMENT').expect(200)).body;
      await report('carlos', 'USER', u.id, 'HARASSMENT').expect(200); // otra denuncia contra la misma cuenta
      await resolve('mod', r.id, 'SUSPEND_USER').expect(403); // un moderador no suspende
      expect((await resolve('boss', r.id, 'SUSPEND_USER', 'acoso reiterado').expect(200)).body.status).toBe('ACTIONED');

      const row = await db.user.findUniqueOrThrow({ where: { id: u.id } });
      expect(row.suspendedAt).not.toBeNull();
      expect(row.suspensionReason).toBe('acoso reiterado');
      await api().get(`/v1/posts/${p.id}`).set(auth('carlos')).expect(404);
      await api().get('/v1/users/troll').set(auth('carlos')).expect(404);
      await api().post('/v1/auth/refresh').send({ refreshToken: login.body.refreshToken }).expect(401);
      // Quien acierta la contraseña sabe por qué; quien no, recibe lo de siempre.
      const blocked = await api().post('/v1/auth/login').send({ identifier: 'troll', password: 'secreto123' }).expect(403);
      expect(blocked.body.code).toBe('ACCOUNT_SUSPENDED');
      await api().post('/v1/auth/login').send({ identifier: 'troll', password: 'otra-cosa' }).expect(401);
      // Sus denuncias abiertas quedan atendidas y no puede volver a registrarse con el mismo correo.
      expect(await db.report.count({ where: { targetOwnerId: u.id, status: 'OPEN' } })).toBe(0);
      await api().post('/v1/auth/register').send({ email: 'troll@test.com', username: 'troll2', password: 'secreto123', acceptTerms: true, birthDate: '1990-05-17' }).expect(409);

      await api().post(`/v1/admin/users/${u.id}/restore`).set(auth('mod')).send({}).expect(403);
      await api().post(`/v1/admin/users/${u.id}/restore`).set(auth('boss')).send({ note: 'apelación aceptada' }).expect(204);
      await api().post('/v1/auth/login').send({ identifier: 'troll', password: 'secreto123' }).expect(200);
      await api().get(`/v1/posts/${p.id}`).set(auth('carlos')).expect(200);
      await api().post(`/v1/admin/users/${u.id}/restore`).set(auth('boss')).send({}).expect(404); // ya no está suspendida
      expect(await db.moderationAction.count({ where: { targetId: u.id, action: { in: ['SUSPEND_USER', 'RESTORE_USER'] } } })).toBe(2);
    });

    it('no se puede suspender a una cuenta del equipo', async () => {
      const r = (await report('berta', 'USER', ids.mod, 'OTHER').expect(200)).body;
      await resolve('boss', r.id, 'SUSPEND_USER').expect(403);
      expect((await db.user.findUniqueOrThrow({ where: { id: ids.mod } })).suspendedAt).toBeNull();
    });
  });
  describe('F08: guardados, permisos para responder y menciones', () => {
    let n = 0;
    const mkPost = (authorKey: string, over: Record<string, unknown> = {}) =>
      db.post.create({
        data: {
          authorId: ids[authorKey], title: `f8-${++n}`, audience: 'PUBLIC', status: 'READY', listenMode: 'UNLIMITED',
          audioKey: `audio/${ids[authorKey]}/f8-${n}.m4a`, durationMs: 5000, segmentsMs: [4000, 1000], ...over,
        } as any,
      });
    // Cada petición sale de una «IP» distinta (trust proxy) para no gastar el límite de 30/min de la ruta.
    let ipSeq = 0;
    const reply = async (as: string, postId: string, status: number) => {
      const a = await asset(ids[as], { purpose: 'REPLY', durationMs: 3000 });
      return api().post(`/v1/posts/${postId}/replies`).set(auth(as)).set('X-Forwarded-For', `10.8.0.${++ipSeq}`).send({ assetId: a.id }).expect(status);
    };
    const inbox = async (as: string) => (await api().get('/v1/notifications').set(auth(as)).expect(200)).body.items;

    beforeAll(async () => {
      for (const u of ['kira', 'lalo', 'mara', 'nico']) await seedUser(u);
      app.getHttpAdapter().getInstance().set('trust proxy', true);
    });

    it('guardar es privado, idempotente y respeta la visibilidad', async () => {
      const p = await mkPost('kira');
      const q = await mkPost('kira');
      await api().post(`/v1/posts/${p.id}/save`).expect(401);
      await api().post(`/v1/posts/${p.id}/save`).set(auth('lalo')).expect(200);
      await api().post(`/v1/posts/${p.id}/save`).set(auth('lalo')).expect(200); // repetir no duplica
      await api().post(`/v1/posts/${q.id}/save`).set(auth('lalo')).expect(200);
      expect(await db.savedPost.count({ where: { userId: ids.lalo, postId: p.id } })).toBe(1);
      const saved = (await api().get('/v1/users/me/saved').set(auth('lalo')).expect(200)).body;
      expect(saved.items.map((x: any) => x.id)).toEqual([q.id, p.id]); // la última guardada primero
      expect(saved.items[0].viewer).toMatchObject({ saved: true });
      expect((await api().get('/v1/users/me/saved').set(auth('mara')).expect(200)).body.items).toEqual([]); // cada quien la suya
      expect((await api().get(`/v1/posts/${p.id}`).set(auth('lalo')).expect(200)).body.viewer.saved).toBe(true);
      expect((await api().get(`/v1/posts/${p.id}`).set(auth('mara')).expect(200)).body.viewer.saved).toBe(false);
      // Paginación por cursor.
      const page1 = (await api().get('/v1/users/me/saved?limit=1').set(auth('lalo')).expect(200)).body;
      expect(page1.items).toHaveLength(1);
      const page2 = (await api().get(`/v1/users/me/saved?limit=1&cursor=${page1.nextCursor}`).set(auth('lalo')).expect(200)).body;
      expect(page2.items[0].id).toBe(p.id);
      // Si deja de verse, desaparece de la lista; quitar siempre se puede.
      await db.post.update({ where: { id: q.id }, data: { deletedAt: new Date() } });
      expect((await api().get('/v1/users/me/saved').set(auth('lalo')).expect(200)).body.items.map((x: any) => x.id)).toEqual([p.id]);
      await api().delete(`/v1/posts/${p.id}/save`).set(auth('lalo')).expect(200);
      await api().delete(`/v1/posts/${p.id}/save`).set(auth('lalo')).expect(200);
      expect((await api().get('/v1/users/me/saved').set(auth('lalo')).expect(200)).body.items).toEqual([]);
      // No se puede guardar lo que no se ve.
      const hidden = await mkPost('kira', { audience: 'FOLLOWERS' });
      await api().post(`/v1/posts/${hidden.id}/save`).set(auth('mara')).expect(404);
    });

    it('permisos para responder: todos, solo seguidores o nadie (la autora siempre)', async () => {
      const all = await mkPost('kira');
      const fol = await mkPost('kira', { replyPolicy: 'FOLLOWERS' });
      const none = await mkPost('kira', { replyPolicy: 'NOBODY' });
      await db.follow.create({ data: { followerId: ids.lalo, followingId: ids.kira, status: 'ACCEPTED' } });
      await db.follow.create({ data: { followerId: ids.nico, followingId: ids.kira, status: 'PENDING' } }); // pendiente no cuenta
      await reply('mara', all.id, 201);
      await reply('lalo', fol.id, 201);
      expect((await reply('mara', fol.id, 403)).body.message).toMatch(/siguen/);
      await reply('nico', fol.id, 403);
      expect((await reply('lalo', none.id, 403)).body.message).toMatch(/no permite/);
      const own = await reply('kira', none.id, 201);
      // Tampoco se salta contestando a una respuesta del hilo.
      await api().post(`/v1/replies/${own.body.id}/replies`).set(auth('lalo')).send({ assetId: (await asset(ids.lalo, { purpose: 'REPLY', durationMs: 3000 })).id }).expect(403);
      expect(await db.reply.count({ where: { postId: none.id } })).toBe(1);
      // El cliente sabe de antemano si puede.
      expect((await api().get(`/v1/posts/${fol.id}`).set(auth('lalo')).expect(200)).body).toMatchObject({ replyPolicy: 'FOLLOWERS', viewer: { canReply: true } });
      expect((await api().get(`/v1/posts/${fol.id}`).set(auth('mara')).expect(200)).body.viewer.canReply).toBe(false);
      expect((await api().get(`/v1/posts/${none.id}`).set(auth('kira')).expect(200)).body.viewer.canReply).toBe(true);
      // La autora lo cambia al editar y rige al momento.
      await api().patch(`/v1/posts/${none.id}`).set(auth('kira')).send({ replyPolicy: 'EVERYONE' }).expect(200);
      await reply('mara', none.id, 201);
      await api().patch(`/v1/posts/${none.id}`).set(auth('mara')).send({ replyPolicy: 'NOBODY' }).expect(404);
      await api().patch(`/v1/posts/${none.id}`).set(auth('kira')).send({ replyPolicy: 'TODOS' }).expect(400);
      // Y se elige al publicar.
      const a = await asset(ids.kira, { purpose: 'POST', durationMs: 4000 });
      const created = await api().post('/v1/posts').set(auth('kira')).send({ assetId: a.id, replyPolicy: 'NOBODY' }).expect(201);
      expect(created.body.replyPolicy).toBe('NOBODY');
    });

    it('menciones: avisa a quien existe y puede ver, una sola vez, y no a uno mismo', async () => {
      await db.block.create({ data: { blockerId: ids.nico, blockedId: ids.kira } });
      const a = await asset(ids.kira, { purpose: 'POST', durationMs: 4000 });
      const created = (await api().post('/v1/posts').set(auth('kira')).send({
        assetId: a.id, description: 'Con @lalo y @MARA, @kira, @nico y @fantasma_x. correo a@b.com no cuenta',
      }).expect(201)).body;
      expect(created.mentions).toEqual(['lalo', 'mara', 'kira', 'nico']); // @fantasma_x no existe; el correo no es mención
      const lalo = (await inbox('lalo')).filter((x: any) => x.type === 'MENTION');
      expect(lalo).toHaveLength(1);
      expect(lalo[0]).toMatchObject({ actor: { username: 'kira' }, postId: created.id });
      expect((await inbox('mara')).filter((x: any) => x.type === 'MENTION')).toHaveLength(1);
      expect((await inbox('kira')).filter((x: any) => x.type === 'MENTION')).toHaveLength(0); // ni a sí misma
      expect((await inbox('nico')).filter((x: any) => x.type === 'MENTION')).toHaveLength(0); // bloqueó a la autora
      // Editar: solo se avisa de las menciones nuevas.
      await api().patch(`/v1/posts/${created.id}`).set(auth('kira')).send({ description: 'Con @lalo y ahora también @nico' }).expect(200);
      expect((await inbox('lalo')).filter((x: any) => x.type === 'MENTION')).toHaveLength(1);
      await api().patch(`/v1/posts/${created.id}`).set(auth('kira')).send({ description: 'Sin nadie' }).expect(200);
      expect((await db.post.findUniqueOrThrow({ where: { id: created.id } })).mentions).toEqual([]);
      // No avisa a quien no puede ver la publicación.
      const priv = await asset(ids.kira, { purpose: 'POST', durationMs: 4000 });
      await api().post('/v1/posts').set(auth('kira')).send({ assetId: priv.id, audience: 'FOLLOWERS', description: 'para @mara' }).expect(201);
      // (la bandeja ya oculta lo que no se ve, así que se mira la tabla: no debe haberse creado ningún aviso nuevo)
      expect(await db.notification.count({ where: { userId: ids.mara, type: 'MENTION' } })).toBe(1);
    });
  });
  describe('solicitudes de mensaje y preferencias de avisos (F09.02, F10.09)', () => {
    let n = 0;
    const open = async (as: string, to: string) => (await api().post('/v1/conversations').set(auth(as)).send({ username: to }).expect(200)).body;
    // Cada petición desde una «IP» distinta para no gastar los límites por minuto.
    let ip = 0;
    const say = async (as: string, conv: string, status: number) => {
      const a = await asset(ids[as], { purpose: 'MESSAGE', durationMs: 3000 });
      return api().post(`/v1/conversations/${conv}/messages`).set(auth(as)).set('X-Forwarded-For', `10.9.0.${++ip}`).send({ assetId: a.id }).expect(status);
    };
    const get = async (as: string, path: string) => (await api().get(path).set(auth(as)).expect(200)).body;
    const post = (as: string, path: string, body: unknown = {}) => api().post(path).set(auth(as)).send(body as object);

    beforeAll(async () => {
      for (const u of ['wanda', 'xavi', 'yago', 'zoe', 'ulises']) await seedUser(u);
      app.getHttpAdapter().getInstance().set('trust proxy', true);
    });

    it('escribir a quien no te sigue crea una solicitud: no aparece en su lista ni suma a lo no oído, pero sí en su bandeja', async () => {
      const c = await open('wanda', 'xavi');
      const sent = (await say('wanda', c.id, 201)).body;
      expect(sent.state).toBe('REQUEST_SENT');
      // Quien escribió la ve en su lista, como pendiente.
      const mine = await get('wanda', '/v1/conversations');
      expect(mine.items.find((x: any) => x.id === c.id)).toMatchObject({ state: 'REQUEST_SENT' });
      // Quien la recibe: no está en la lista principal ni suma a lo no oído; sí en solicitudes.
      expect((await get('xavi', '/v1/conversations')).items.find((x: any) => x.id === c.id)).toBeUndefined();
      expect(await get('xavi', '/v1/conversations/unread-count')).toEqual({ count: 0, requests: 1 });
      const reqs = await get('xavi', '/v1/conversations/requests');
      expect(reqs.items).toHaveLength(1);
      expect(reqs.items[0]).toMatchObject({ id: c.id, state: 'REQUEST_RECEIVED', unread: 1, with: { username: 'wanda' } });
      // Puede oír lo que le mandan para decidir.
      const msgs = await get('xavi', `/v1/conversations/${c.id}/messages`);
      expect(msgs.state).toBe('REQUEST_RECEIVED');
      await post('xavi', `/v1/messages/${msgs.items[0].id}/play`).expect(200);
      // Quien escribió no ve la bandeja de solicitudes de otros.
      expect((await get('wanda', '/v1/conversations/requests')).items).toEqual([]);
    });

    it('mientras no acepten, solo caben 3 mensajes; aceptar la convierte en un chat normal', async () => {
      const c = await open('wanda', 'yago');
      await say('wanda', c.id, 201); await say('wanda', c.id, 201); await say('wanda', c.id, 201);
      expect((await say('wanda', c.id, 403)).body.message).toMatch(/Espera a que acepte/);
      expect(await db.message.count({ where: { conversationId: c.id } })).toBe(3);
      // Solo quien la recibe puede aceptar.
      await post('wanda', `/v1/conversations/${c.id}/accept`).expect(403);
      await post('ulises', `/v1/conversations/${c.id}/accept`).expect(404); // ajeno a la conversación
      expect((await post('yago', `/v1/conversations/${c.id}/accept`).expect(200)).body.state).toBe('ACTIVE');
      await post('yago', `/v1/conversations/${c.id}/accept`).expect(200); // idempotente
      expect((await get('yago', '/v1/conversations')).items.find((x: any) => x.id === c.id)).toMatchObject({ state: 'ACTIVE', unread: 3 });
      expect(await get('yago', '/v1/conversations/unread-count')).toEqual({ count: 3, requests: 0 });
      await say('wanda', c.id, 201); // ya sin tope
      expect((await get('wanda', `/v1/conversations/${c.id}/messages`)).state).toBe('ACTIVE');
    });

    it('contestar equivale a aceptar', async () => {
      const c = await open('wanda', 'zoe');
      await say('wanda', c.id, 201);
      const reply = (await say('zoe', c.id, 201)).body;
      expect(reply.state).toBe('ACTIVE');
      expect((await get('wanda', '/v1/conversations')).items.find((x: any) => x.id === c.id)).toMatchObject({ state: 'ACTIVE' });
      expect((await get('zoe', '/v1/conversations/requests')).items).toEqual([]);
    });

    it('rechazar: quien escribió no puede seguir y no se entera; quien rechazó la deja de ver', async () => {
      const c = await open('ulises', 'wanda');
      await say('ulises', c.id, 201);
      await post('ulises', `/v1/conversations/${c.id}/decline`).expect(409); // no es suya para rechazar
      expect((await post('wanda', `/v1/conversations/${c.id}/decline`).expect(200)).body.state).toBe('REQUEST_DECLINED');
      await post('wanda', `/v1/conversations/${c.id}/decline`).expect(200); // ya rechazada, sigue igual
      expect((await get('wanda', '/v1/conversations/requests')).items).toEqual([]);
      expect(await get('wanda', '/v1/conversations/unread-count')).toMatchObject({ requests: 0 });
      expect((await get('wanda', '/v1/conversations')).items.find((x: any) => x.id === c.id)).toBeUndefined();
      // Para quien escribió sigue pareciendo «enviada», pero ya no puede mandar más.
      expect((await get('ulises', '/v1/conversations')).items.find((x: any) => x.id === c.id)).toMatchObject({ state: 'REQUEST_SENT' });
      expect((await say('ulises', c.id, 403)).body.message).toMatch(/No puedes enviar/);
      // Si luego ella le escribe, se reabre como chat normal.
      await say('wanda', c.id, 201);
      expect((await get('ulises', '/v1/conversations')).items.find((x: any) => x.id === c.id)).toMatchObject({ state: 'ACTIVE' });
      await say('ulises', c.id, 201);
    });

    it('si quien recibe ya sigue a quien escribe, no hay solicitud', async () => {
      await db.follow.create({ data: { followerId: ids.zoe, followingId: ids.yago, status: 'ACCEPTED' } });
      await db.follow.create({ data: { followerId: ids.xavi, followingId: ids.ulises, status: 'PENDING' } }); // pendiente no vale
      const c = await open('yago', 'zoe');
      expect((await say('yago', c.id, 201)).body.state).toBe('ACTIVE');
      expect((await get('zoe', '/v1/conversations')).items.find((x: any) => x.id === c.id)).toMatchObject({ state: 'ACTIVE' });
      const d = await open('ulises', 'xavi');
      expect((await say('ulises', d.id, 201)).body.state).toBe('REQUEST_SENT');
    });

    it('una solicitud no hace sonar el móvil; un chat normal sí', async () => {
      const calls: string[] = [];
      const spy = jest.spyOn(app.get(NotificationsService), 'pushMessage').mockImplementation((async (to: string) => { calls.push(to); }) as any);
      try {
        const c = await open('xavi', 'yago');
        await say('xavi', c.id, 201); // yago no sigue a xavi → solicitud
        expect(calls).toEqual([]);
        await post('yago', `/v1/conversations/${c.id}/accept`).expect(200);
        await say('xavi', c.id, 201);
        expect(calls).toEqual([ids.yago]);
      } finally { spy.mockRestore(); }
    });

    describe('preferencias de avisos', () => {
      const inbox = async (as: string) => (await get(as, '/v1/notifications')).items;
      const put = (as: string, body: unknown) => api().put('/v1/notifications/preferences').set(auth(as)).send(body as object);

      it('por defecto todo activo; se guardan parcialmente y se validan', async () => {
        await api().get('/v1/notifications/preferences').expect(401);
        expect(await get('wanda', '/v1/notifications/preferences')).toEqual({
          follows: true, likes: true, replies: true, mentions: true, messages: true, push: true, quietStart: null, quietEnd: null, utcOffsetMin: 0,
        });
        expect((await put('wanda', { likes: false, quietStart: 22 * 60, quietEnd: 7 * 60, utcOffsetMin: 60 }).expect(200)).body)
          .toMatchObject({ likes: false, follows: true, quietStart: 1320, quietEnd: 420, utcOffsetMin: 60 });
        expect(await get('wanda', '/v1/notifications/preferences')).toMatchObject({ likes: false, replies: true, quietStart: 1320 });
        // Cambiar una cosa no toca las demás; null quita el horario.
        expect((await put('wanda', { push: false }).expect(200)).body).toMatchObject({ push: false, likes: false, quietStart: 1320 });
        expect((await put('wanda', { quietStart: null, quietEnd: null }).expect(200)).body).toMatchObject({ quietStart: null, quietEnd: null, push: false });
        await put('wanda', { likes: 'no' }).expect(400);
        await put('wanda', { quietStart: 1440, quietEnd: 0 }).expect(400);
        await put('wanda', { utcOffsetMin: 9999 }).expect(400);
        await put('wanda', { quietStart: 60 }).expect(400); // inicio sin fin
        await put('wanda', { push: true, likes: true }).expect(200);
      });

      it('una familia apagada no crea el aviso; las demás siguen', async () => {
        n++;
        await put('yago', { likes: false }).expect(200);
        const p = await db.post.create({ data: { authorId: ids.yago, title: `pref${n}`, audience: 'PUBLIC', status: 'READY', listenMode: 'UNLIMITED', audioKey: `audio/q/pref${n}.m4a`, durationMs: 5000, segmentsMs: [5000] } as any });
        await api().post(`/v1/posts/${p.id}/like`).set(auth('xavi')).expect(200);
        expect((await inbox('yago')).filter((x: any) => x.type === 'LIKE' && x.postId === p.id)).toHaveLength(0);
        expect(await db.notification.count({ where: { userId: ids.yago, postId: p.id } })).toBe(0);
        await api().post('/v1/users/xavi/follow').set(auth('yago')).expect(200);
        expect((await inbox('xavi')).filter((x: any) => x.type === 'FOLLOW')).toHaveLength(1); // lo de xavi no se tocó
        await put('yago', { likes: true }).expect(200);
      });

      it('push apagado o en horas de silencio: el aviso llega a la bandeja pero no suena', async () => {
        const sent: string[] = [];
        const svc = app.get(NotificationsService);
        const spy = jest.spyOn(svc as any, 'sendPush').mockImplementation(async (x: any) => { sent.push(x.type); });
        try {
          const follow = async (from: string, to: string) => { await db.follow.deleteMany({ where: { followerId: ids[from], followingId: ids[to] } }); await svc.notify({ userId: ids[to], actorId: ids[from], type: 'FOLLOW' }); };
          await db.notification.deleteMany({ where: { userId: ids.zoe } });
          await follow('xavi', 'zoe');
          expect(sent).toEqual(['FOLLOW']); // preferencias por defecto: suena
          await put('zoe', { push: false }).expect(200);
          await db.notification.deleteMany({ where: { userId: ids.zoe } });
          await follow('xavi', 'zoe');
          expect(sent).toEqual(['FOLLOW']); // no suena otra vez…
          expect(await db.notification.count({ where: { userId: ids.zoe, type: 'FOLLOW' } })).toBe(1); // …pero está en la bandeja
          // Horario de silencio que abarca todo el día salvo un minuto: ahora cae dentro seguro.
          const nowMin = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
          await put('zoe', { push: true, quietStart: nowMin, quietEnd: (nowMin + 2) % 1440, utcOffsetMin: 0 }).expect(200);
          await db.notification.deleteMany({ where: { userId: ids.zoe } });
          await follow('xavi', 'zoe');
          expect(sent).toEqual(['FOLLOW']);
          await put('zoe', { quietStart: null, quietEnd: null }).expect(200);
        } finally { spy.mockRestore(); }
      });

      it('«mensajes» apagado calla el push de mensajes de voz', async () => {
        await put('xavi', { messages: false }).expect(200);
        const fcm = jest.fn();
        const svc = app.get(NotificationsService) as any;
        const realPush = svc.push;
        svc.push = { enabled: true, send: fcm.mockResolvedValue('sent') };
        try {
          await db.pushDevice.create({ data: { userId: ids.xavi, token: 'tok-xavi-'.padEnd(30, 'x'), platform: 'ANDROID' } });
          await svc.pushMessage(ids.xavi, ids.wanda, 'conv-x');
          expect(fcm).not.toHaveBeenCalled();
          await put('xavi', { messages: true }).expect(200);
          await svc.pushMessage(ids.xavi, ids.wanda, 'conv-x');
          expect(fcm).toHaveBeenCalledTimes(1);
        } finally { svc.push = realPush; }
      });
    });
  });
  describe('chats en tiempo real y estados (F09.05-07)', () => {
    type Client = { ws: any; events: any[]; wait: (pred: (e: any) => boolean, ms?: number) => Promise<any>; close: () => void };
    const open: Client[] = [];
    let base = '';
    let ip = 0;
    const connect = (as: string | null, token = as ? tokens[as] : 'basura'): Promise<Client> => new Promise((resolve, reject) => {
      const ws = new WebSocketClient(`${base}/v1/chats/ws?access_token=${token}`);
      const events: any[] = [];
      const waiters: { pred: (e: any) => boolean; res: (e: any) => void }[] = [];
      ws.on('message', (d: Buffer) => {
        const e = JSON.parse(d.toString());
        events.push(e);
        for (const w of [...waiters]) if (w.pred(e)) { waiters.splice(waiters.indexOf(w), 1); w.res(e); }
      });
      const c: Client = {
        ws, events, close: () => ws.close(),
        wait: (pred, ms = 2000) => new Promise((res, rej) => {
          const hit = events.find(pred);
          if (hit) return res(hit);
          const t = setTimeout(() => rej(new Error(`sin evento a tiempo; llegaron: ${JSON.stringify(events)}`)), ms);
          waiters.push({ pred, res: (e) => { clearTimeout(t); res(e); } });
        }),
      };
      open.push(c);
      ws.on('open', () => c.wait((e) => e.type === 'ready').then(() => resolve(c), reject));
      ws.on('unexpected-response', (_req: unknown, res: { statusCode: number }) => reject(new Error(`HTTP ${res.statusCode}`)));
      ws.on('error', reject);
    });
    // Un evento que NO debe llegar: se espera un poco y se comprueba.
    const quiet = async (c: Client, pred: (e: any) => boolean, ms = 250) => { await new Promise((r) => setTimeout(r, ms)); expect(c.events.filter(pred)).toEqual([]); };
    const openConv = async (as: string, to: string) => (await api().post('/v1/conversations').set(auth(as)).send({ username: to }).expect(200)).body;
    const say = async (as: string, conv: string) => {
      const a = await asset(ids[as], { purpose: 'MESSAGE', durationMs: 3000 });
      return (await api().post(`/v1/conversations/${conv}/messages`).set(auth(as)).set('X-Forwarded-For', `10.7.0.${++ip}`).send({ assetId: a.id }).expect(201)).body;
    };
    const msgs = async (as: string, conv: string) => (await api().get(`/v1/conversations/${conv}/messages`).set(auth(as)).expect(200)).body;

    beforeAll(async () => {
      for (const u of ['berto', 'cleo', 'dario', 'elsa']) await seedUser(u);
      app.getHttpAdapter().getInstance().set('trust proxy', true);
      await app.listen(0);
      base = (await app.getUrl()).replace('http', 'ws').replace('[::1]', 'localhost');
      await db.follow.create({ data: { followerId: ids.cleo, followingId: ids.berto, status: 'ACCEPTED' } });
      await db.follow.create({ data: { followerId: ids.berto, followingId: ids.cleo, status: 'ACCEPTED' } });
    });
    afterEach(() => { for (const c of open.splice(0)) c.close(); });

    it('exige un token válido y no hay más conexiones que las permitidas', async () => {
      await expect(connect(null)).rejects.toThrow(/401/);
      await expect(connect(null, '')).rejects.toThrow(/401/);
      for (let i = 0; i < 5; i++) await connect('berto');
      await expect(connect('berto')).rejects.toThrow(/429/);
      await connect('cleo'); // el tope es por persona
    });

    it('un mensaje nuevo avisa a ambos lados y queda entregado si la otra parte está conectada', async () => {
      const c = await openConv('berto', 'cleo');
      const cleo = await connect('cleo');
      const berto = await connect('berto');
      const m = await say('berto', c.id);
      await cleo.wait((e) => e.type === 'message' && e.conversationId === c.id);
      await berto.wait((e) => e.type === 'message' && e.conversationId === c.id); // otros dispositivos de quien envía
      expect(m.status).toBe('DELIVERED'); // cleo tenía la app abierta
      expect(await db.message.findUniqueOrThrow({ where: { id: m.id } })).toMatchObject({ playedAt: null });
      expect((await db.message.findUniqueOrThrow({ where: { id: m.id } })).deliveredAt).not.toBeNull();
    });

    it('sin conexión queda «enviado»; al abrir la conversación pasa a «entregado» y se avisa; oírlo lo deja «escuchado»', async () => {
      const c = await openConv('berto', 'cleo');
      const berto = await connect('berto');
      const m = await say('berto', c.id); // cleo no está conectada
      expect(m.status).toBe('SENT');
      expect((await msgs('berto', c.id)).items.find((x: any) => x.id === m.id)).toMatchObject({ mine: true, status: 'SENT' });
      const seen = (await msgs('cleo', c.id)).items.find((x: any) => x.id === m.id);
      expect(seen).toMatchObject({ mine: false, listened: false });
      await berto.wait((e) => e.type === 'delivered' && e.conversationId === c.id);
      expect((await msgs('berto', c.id)).items.find((x: any) => x.id === m.id).status).toBe('DELIVERED');
      await api().post(`/v1/messages/${m.id}/play`).set(auth('cleo')).expect(200);
      const played = await berto.wait((e) => e.type === 'played' && e.messageId === m.id);
      expect(played.conversationId).toBe(c.id);
      expect((await msgs('berto', c.id)).items.find((x: any) => x.id === m.id).status).toBe('LISTENED');
      expect((await msgs('cleo', c.id)).items.find((x: any) => x.id === m.id).listened).toBe(true);
      // Oírlo uno mismo no cambia nada de lo suyo.
      await api().post(`/v1/messages/${m.id}/play`).set(auth('berto')).expect(200);
      expect((await db.message.findUniqueOrThrow({ where: { id: m.id } })).playedAt).not.toBeNull();
    });

    it('«grabando…» llega solo a la otra parte, solo en conversaciones propias y sin bloqueo', async () => {
      const c = await openConv('berto', 'cleo');
      const cleo = await connect('cleo');
      const berto = await connect('berto');
      const elsa = await connect('elsa');
      berto.ws.send(JSON.stringify({ type: 'recording', conversationId: c.id, on: true }));
      const e = await cleo.wait((x) => x.type === 'recording');
      expect(e).toEqual({ type: 'recording', conversationId: c.id, userId: ids.berto, on: true });
      berto.ws.send(JSON.stringify({ type: 'recording', conversationId: c.id, on: false }));
      await cleo.wait((x) => x.type === 'recording' && x.on === false);
      await quiet(berto, (x) => x.type === 'recording'); // no se avisa a quien graba
      // Una conversación ajena no sirve para espiar ni molestar.
      elsa.ws.send(JSON.stringify({ type: 'recording', conversationId: c.id, on: true }));
      await quiet(cleo, (x) => x.type === 'recording' && x.userId === ids.elsa);
      await quiet(berto, (x) => x.type === 'recording' && x.userId === ids.elsa);
      // Basura y tipos desconocidos se ignoran sin cerrar la conexión.
      berto.ws.send('no es json'); berto.ws.send(JSON.stringify({ type: 'otra', x: 1 })); berto.ws.send(JSON.stringify({ type: 'recording', conversationId: 5, on: 'sí' }));
      await new Promise((r) => setTimeout(r, 150));
      expect(cleo.events.filter((y) => y.type === 'recording')).toHaveLength(2); // solo los dos de antes
      expect(berto.ws.readyState).toBe(1);
      // Con un bloqueo, nada.
      await db.block.create({ data: { blockerId: ids.cleo, blockedId: ids.berto } });
      const before = cleo.events.length;
      berto.ws.send(JSON.stringify({ type: 'recording', conversationId: c.id, on: true }));
      await new Promise((r) => setTimeout(r, 250));
      expect(cleo.events.length).toBe(before);
      await db.block.deleteMany({ where: { blockerId: ids.cleo, blockedId: ids.berto } });
    });

    it('solicitudes: no se revela entrega, escucha ni «grabando» a quien escribió, y al aceptar se le avisa', async () => {
      const c = await openConv('dario', 'elsa'); // elsa no sigue a dario → solicitud
      const dario = await connect('dario');
      const elsa = await connect('elsa');
      const m = await say('dario', c.id);
      await elsa.wait((e) => e.type === 'message' && e.conversationId === c.id); // se entera de que hay algo…
      expect(m.status).toBe('SENT'); // …aunque esté conectada: no se marca entregado
      await msgs('elsa', c.id); // la abre para decidir
      await api().post(`/v1/messages/${m.id}/play`).set(auth('elsa')).expect(200); // y lo oye
      await quiet(dario, (e) => e.type === 'delivered' || e.type === 'played');
      expect((await msgs('dario', c.id)).items.find((x: any) => x.id === m.id).status).toBe('SENT');
      elsa.ws.send(JSON.stringify({ type: 'recording', conversationId: c.id, on: true }));
      await quiet(dario, (e) => e.type === 'recording');
      await api().post(`/v1/conversations/${c.id}/accept`).set(auth('elsa')).expect(200);
      await dario.wait((e) => e.type === 'conversation' && e.conversationId === c.id);
      // Quien escribió sí puede avisar de que graba, también durante la solicitud.
      elsa.events.length = 0;
      dario.ws.send(JSON.stringify({ type: 'recording', conversationId: c.id, on: true }));
      await elsa.wait((e) => e.type === 'recording');
    });
  });
  describe('Echo: compartir con una reflexión de voz (F08.06)', () => {
    let n = 0;
    let ipSeq = 0;
    const mkPost = (authorKey: string, over: Record<string, unknown> = {}) =>
      db.post.create({
        data: {
          authorId: ids[authorKey], title: `echo-${++n}`, audience: 'PUBLIC', status: 'READY', listenMode: 'UNLIMITED',
          audioKey: `audio/${ids[authorKey]}/echo-${n}.m4a`, durationMs: 5000, segmentsMs: [4000, 1000], ...over,
        } as any,
      });
    const echo = async (as: string, postId: string, status: number, assetOver: Record<string, unknown> = {}) => {
      const a = await asset(ids[as], { durationMs: 20_000, ...assetOver });
      return api().post(`/v1/posts/${postId}/echo`).set(auth(as)).set('X-Forwarded-For', `10.9.0.${++ipSeq}`)
        .send({ assetId: a.id, title: 'mi reflexión' }).expect(status);
    };

    beforeAll(async () => {
      for (const u of ['fabi', 'gael', 'ines', 'jano', 'kiko']) await seedUser(u);
      app.getHttpAdapter().getInstance().set('trust proxy', true);
    });

    it('crea el Echo con tarjeta del original, cuenta y avisa a la autora', async () => {
      const orig = await mkPost('fabi');
      await api().post(`/v1/posts/${orig.id}/echo`).expect(401);
      const r = (await echo('gael', orig.id, 201)).body;
      expect(r.echoOf).toMatchObject({ id: orig.id, title: orig.title, author: { username: 'fabi' } });
      expect(r.echoOf.audioKey).toBeUndefined(); // no se copia ni se expone el audio del original
      expect(r.author.username).toBe('gael');
      const o = (await api().get(`/v1/posts/${orig.id}`).set(auth('ines')).expect(200)).body;
      expect(o.counts.echoes).toBe(1);
      const list = (await api().get(`/v1/posts/${orig.id}/echoes`).set(auth('ines')).expect(200)).body;
      expect(list.items.map((x: any) => x.id)).toEqual([r.id]);
      const notif = (await api().get('/v1/notifications').set(auth('fabi')).expect(200)).body.items.filter((i: any) => i.type === 'ECHO');
      expect(notif).toHaveLength(1);
      expect(notif[0].postId).toBe(r.id);
      // el Echo aparece en el perfil de quien comparte
      const prof = (await api().get('/v1/users/gael/posts').set(auth('ines')).expect(200)).body.items;
      expect(prof.find((x: any) => x.id === r.id).echoOf.id).toBe(orig.id);
    });

    it('un solo Echo por persona y publicación, y no se comparte un Echo', async () => {
      const orig = await mkPost('fabi');
      const first = (await echo('gael', orig.id, 201)).body;
      await echo('gael', orig.id, 409);
      await echo('ines', first.id, 400); // un Echo de un Echo
      await echo('ines', orig.id, 201); // otra persona sí puede
      // si borro mi Echo, puedo volver a compartir
      await api().delete(`/v1/posts/${first.id}`).set(auth('gael')).expect(204);
      await echo('gael', orig.id, 201);
      expect((await api().get(`/v1/posts/${orig.id}`).set(auth('jano')).expect(200)).body.counts.echoes).toBe(2);
    });

    it('solo se comparte lo público de cuentas públicas y visible', async () => {
      const foll = await mkPost('fabi', { audience: 'FOLLOWERS' });
      await db.follow.create({ data: { followerId: ids.gael, followingId: ids.fabi, status: 'ACCEPTED' } });
      await echo('gael', foll.id, 403); // la ve, pero no es pública
      await echo('ines', foll.id, 404); // ni la ve
      const pub = await mkPost('fabi');
      await db.block.create({ data: { blockerId: ids.fabi, blockedId: ids.kiko } });
      await echo('kiko', pub.id, 404); // bloqueado
      const gone = await mkPost('fabi', { deletedAt: new Date() });
      await echo('gael', gone.id, 404);
    });

    it('la reflexión no pasa de 2 minutos y debe ser un audio propio y listo', async () => {
      const orig = await mkPost('fabi');
      await echo('jano', orig.id, 400, { durationMs: 121_000 });
      const ajeno = await asset(ids.ines);
      await api().post(`/v1/posts/${orig.id}/echo`).set(auth('jano')).set('X-Forwarded-For', `10.9.1.${++ipSeq}`).send({ assetId: ajeno.id }).expect(400);
      await echo('jano', orig.id, 201, { durationMs: 120_000 });
    });

    it('si el original se borra o deja de verse, la tarjeta dice «no disponible» sin filtrar nada', async () => {
      const orig = await mkPost('fabi', { title: 'secreto-echo' });
      const r = (await echo('gael', orig.id, 201)).body;
      await db.post.update({ where: { id: orig.id }, data: { deletedAt: new Date() } });
      const v = (await api().get(`/v1/posts/${r.id}`).set(auth('ines')).expect(200)).body;
      expect(v.echoOf).toEqual({ id: orig.id, unavailable: true });
      expect(JSON.stringify(v)).not.toContain('secreto-echo');
      // y no cuenta como Echo de nada visible
      const orig2 = await mkPost('fabi');
      const r2 = (await echo('gael', orig2.id, 201)).body;
      await db.block.create({ data: { blockerId: ids.fabi, blockedId: ids.jano } });
      // jano ve el Echo de gael, pero el original de quien lo bloqueó llega como «no disponible»
      const seen = (await api().get(`/v1/posts/${r2.id}`).set(auth('jano')).expect(200)).body;
      expect(seen.echoOf).toEqual({ id: orig2.id, unavailable: true });
    });

    it('OneListen: el Echo no devuelve el permiso de escucha del original', async () => {
      const orig = await mkPost('fabi', { listenMode: 'ONE_LISTEN' });
      const r = (await echo('ines', orig.id, 201)).body;
      // el Echo es una publicación propia de ines con su propio modo, y no trae el audio del original
      expect(r.listenMode).toBe('UNLIMITED');
      expect(r.echoOf.listenMode).toBe('ONE_LISTEN');
      // consumir el original sigue siendo por el original: el Echo no crea ni borra sesiones de escucha
      expect(await db.listenSession.count({ where: { postId: orig.id, userId: ids.ines } })).toBe(0);
      const play = await api().post(`/v1/posts/${r.id}/play`).set(auth('jano')).expect((x) => { if (x.status >= 500) throw new Error('5xx'); });
      expect(play.body.url ?? '').not.toContain(orig.id);
    });
  });
  describe('chats: responder, silenciar/archivar e idempotencia (F09.09, .12, .15, .16)', () => {
    let ip = 0;
    const conv = async (a: string, b: string) => (await api().post('/v1/conversations').set(auth(a)).set('X-Forwarded-For', `10.5.0.${++ip}`).send({ username: b }).expect(200)).body.id as string;
    const send = async (as: string, id: string, body: Record<string, unknown> = {}, status = 201) => {
      const a = await asset(ids[as], { purpose: 'MESSAGE', durationMs: 3000 });
      return api().post(`/v1/conversations/${id}/messages`).set(auth(as)).set('X-Forwarded-For', `10.6.0.${++ip}`).send({ assetId: a.id, ...body }).expect(status);
    };
    const list = async (as: string, q = '') => (await api().get(`/v1/conversations${q}`).set(auth(as)).expect(200)).body.items;
    const badge = async (as: string) => (await api().get('/v1/conversations/unread-count').set(auth(as)).expect(200)).body.count;
    const settings = async (as: string, id: string, body: Record<string, unknown>) =>
      (await api().patch(`/v1/conversations/${id}/settings`).set(auth(as)).send(body).expect(200)).body;

    beforeAll(async () => {
      const users = ['f9lupe', 'f9mario', 'f9nora', 'f9omar', 'f9pita', 'f9quin', 'f9rene', 'f9sol'];
      for (const u of users) await seedUser(u);
      // Todos se siguen por parejas para que no sean solicitudes de mensaje.
      for (const [a, b] of [['f9lupe', 'f9mario'], ['f9nora', 'f9omar'], ['f9pita', 'f9quin'], ['f9rene', 'f9sol'], ['f9lupe', 'f9nora']]) {
        for (const [x, y] of [[a, b], [b, a]]) await db.follow.create({ data: { followerId: ids[x], followingId: ids[y], status: 'ACCEPTED' } });
      }
      app.getHttpAdapter().getInstance().set('trust proxy', true);
    });

    it('responder a un mensaje concreto: tarjeta, solo de la misma conversación y «no disponible» si se borra', async () => {
      const c = await conv('f9lupe', 'f9mario');
      const first = (await send('f9lupe', c)).body;
      const answer = (await send('f9mario', c, { replyToId: first.id })).body;
      expect(answer.replyTo).toEqual({ id: first.id, mine: false, durationMs: 3000 });
      const seen = (await api().get(`/v1/conversations/${c}/messages`).set(auth('f9lupe')).expect(200)).body.items;
      expect(seen.find((m: any) => m.id === answer.id).replyTo).toEqual({ id: first.id, mine: true, durationMs: 3000 });
      await send('f9mario', c, { replyToId: '00000000-0000-4000-8000-000000000000' }, 400);
      const foreign = (await send('f9nora', await conv('f9nora', 'f9omar'))).body;
      await send('f9mario', c, { replyToId: foreign.id }, 400); // de otra conversación
      await api().delete(`/v1/messages/${first.id}`).set(auth('f9lupe')).expect(204);
      const after = (await api().get(`/v1/conversations/${c}/messages`).set(auth('f9mario')).expect(200)).body.items;
      expect(after.find((m: any) => m.id === answer.id).replyTo).toEqual({ id: first.id, unavailable: true });
      await send('f9mario', c, { replyToId: first.id }, 400); // ya borrado
    });

    it('reintentar con el mismo clientId no duplica; simultáneos devuelven el mismo; otra conversación es 409', async () => {
      const c = await conv('f9lupe', 'f9mario');
      const a = await asset(ids.f9lupe, { purpose: 'MESSAGE', durationMs: 3000 });
      const post = (cid: string, assetId: string, to = c) => api().post(`/v1/conversations/${to}/messages`).set(auth('f9lupe')).set('X-Forwarded-For', `10.6.1.${++ip}`).send({ assetId, clientId: cid });
      const r1 = (await post('dev1-0001-aaaa', a.id).expect(201)).body;
      const r2 = (await post('dev1-0001-aaaa', a.id).expect(201)).body;
      expect(r2.id).toBe(r1.id);
      expect(await db.message.count({ where: { senderId: ids.f9lupe, clientId: 'dev1-0001-aaaa' } })).toBe(1);
      const b = await asset(ids.f9lupe, { purpose: 'MESSAGE', durationMs: 3000 });
      const race = await Promise.all([1, 2, 3, 4].map(() => post('dev1-0002-bbbb', b.id)));
      expect(race.every((x) => x.status === 201)).toBe(true);
      expect(new Set(race.map((x) => x.body.id)).size).toBe(1);
      expect(await db.message.count({ where: { senderId: ids.f9lupe, clientId: 'dev1-0002-bbbb' } })).toBe(1);
      const other = await conv('f9lupe', 'f9nora');
      const x = await asset(ids.f9lupe, { purpose: 'MESSAGE', durationMs: 3000 });
      await post('dev1-0001-aaaa', x.id, other).expect(409);
      await send('f9lupe', c, { clientId: 'x' }, 400);
      await send('f9lupe', c, { clientId: 'con espacios y símbolos!' }, 400);
    });

    it('silenciar: sigue en la bandeja, no suma a la insignia y es privado', async () => {
      const c = await conv('f9pita', 'f9quin');
      await send('f9pita', c);
      await send('f9pita', c);
      expect(await badge('f9quin')).toBe(2);
      expect(await settings('f9quin', c, { muted: true })).toEqual({ muted: true, archived: false });
      expect(await badge('f9quin')).toBe(0);
      const item = (await list('f9quin')).find((i: any) => i.id === c);
      expect(item).toMatchObject({ muted: true, archived: false, unread: 2 });
      expect((await list('f9pita')).find((i: any) => i.id === c)).toMatchObject({ muted: false }); // lo de quin es de quin
      expect(await settings('f9quin', c, { muted: false })).toMatchObject({ muted: false });
      expect(await badge('f9quin')).toBe(2);
      await api().patch(`/v1/conversations/${c}/settings`).set(auth('f9sol')).send({ muted: true }).expect(404); // ajena
      await api().patch(`/v1/conversations/${c}/settings`).set(auth('f9quin')).send({ muted: 'si' }).expect(400);
    });

    it('archivar: sale de la bandeja, vuelve con un mensaje nuevo salvo que esté silenciada', async () => {
      const c = await conv('f9rene', 'f9sol');
      await send('f9rene', c);
      await settings('f9sol', c, { archived: true });
      expect((await list('f9sol')).map((i: any) => i.id)).not.toContain(c);
      expect((await list('f9sol', '?archived=true')).map((i: any) => i.id)).toEqual([c]);
      expect((await list('f9rene')).map((i: any) => i.id)).toContain(c); // quien escribió la sigue viendo
      await send('f9rene', c); // un mensaje nuevo la desarchiva
      expect((await list('f9sol')).map((i: any) => i.id)).toContain(c);
      expect((await list('f9sol', '?archived=true'))).toEqual([]);
      // archivada y silenciada: se queda archivada
      await settings('f9sol', c, { archived: true, muted: true });
      await send('f9rene', c);
      expect((await list('f9sol')).map((i: any) => i.id)).not.toContain(c);
      expect((await list('f9sol', '?archived=true')).map((i: any) => i.id)).toEqual([c]);
      await api().get('/v1/conversations?archived=quizas').set(auth('f9sol')).expect(400);
    });
  });
  describe('F10: agrupación, alertas de seguridad y enlaces profundos', () => {
    let n = 0;
    const mkPost = (authorKey: string) =>
      db.post.create({
        data: {
          authorId: ids[authorKey], title: `f10-${++n}`, audience: 'PUBLIC', status: 'READY', listenMode: 'UNLIMITED',
          audioKey: `audio/${ids[authorKey]}/f10-${n}.m4a`, durationMs: 5000, segmentsMs: [4000, 1000],
        } as any,
      });
    const inbox = async (as: string, q = '') => (await api().get(`/v1/notifications${q}`).set(auth(as)).expect(200)).body;
    const unread = async (as: string) => (await api().get('/v1/notifications/unread-count').set(auth(as)).expect(200)).body.count;
    let ip = 0;
    const login = (id: string, deviceId?: string) =>
      api().post('/v1/auth/login').set('X-Forwarded-For', `10.4.0.${++ip}`).send({ identifier: id, password: 'secreto123', ...(deviceId ? { deviceId } : {}) });

    beforeAll(async () => {
      for (const u of ['gabi', 'hugi', 'isa']) await seedUser(u);
      for (const u of ['jose', 'kati']) await register(u); // necesitan contraseña real para iniciar sesión
      app.getHttpAdapter().getInstance().set('trust proxy', true);
    });

    it('agrupa los me gusta de la misma publicación y los nuevos seguidores; marcar el grupo lo lee entero', async () => {
      const p = await mkPost('gabi');
      for (const u of ['hugi', 'isa', 'jose']) await api().post(`/v1/posts/${p.id}/like`).set(auth(u)).expect(200);
      const other = await mkPost('gabi');
      await api().post(`/v1/posts/${other.id}/like`).set(auth('kati')).expect(200);
      for (const u of ['hugi', 'isa']) await api().post('/v1/users/gabi/follow').set(auth(u)).expect((r) => { if (r.status >= 300) throw new Error(`follow ${r.status}`); });
      const items = (await inbox('gabi')).items;
      const likes = items.find((i: any) => i.type === 'LIKE' && i.postId === p.id);
      expect(likes.count).toBe(3);
      expect(likes.ids).toHaveLength(3);
      expect(likes.actors).toHaveLength(3);
      expect(likes.link).toBe(`/p/${p.id}`);
      expect(items.find((i: any) => i.type === 'LIKE' && i.postId === other.id).count).toBe(1);
      const follows = items.find((i: any) => i.type === 'FOLLOW');
      expect(follows.count).toBe(2);
      expect(await unread('gabi')).toBe(6); // 3 + 1 + 2 filas (el contador cuenta avisos, no grupos)
      // Marcar solo el grupo: lo suyo se lee y lo demás no.
      await api().post('/v1/notifications/read').set(auth('gabi')).send({ ids: likes.ids }).expect(204);
      expect(await unread('gabi')).toBe(3);
      const after = (await inbox('gabi')).items;
      expect(after.find((i: any) => i.id === likes.id).read).toBe(true);
      expect(after.find((i: any) => i.type === 'FOLLOW').read).toBe(false);
    });

    it('un grupo con un aviso sin leer no cuenta como leído', async () => {
      const p = await mkPost('hugi');
      await api().post(`/v1/posts/${p.id}/like`).set(auth('isa')).expect(200);
      const first = (await inbox('hugi')).items.find((i: any) => i.postId === p.id);
      await api().post('/v1/notifications/read').set(auth('hugi')).send({ ids: first.ids }).expect(204);
      await api().post(`/v1/posts/${p.id}/like`).set(auth('jose')).expect(200);
      const g = (await inbox('hugi')).items.find((i: any) => i.postId === p.id);
      expect(g.count).toBe(2);
      expect(g.read).toBe(false);
      // Leído solo el más reciente (la cabeza del grupo): el grupo sigue sin leer porque queda uno antiguo.
      const p2 = await mkPost('hugi');
      for (const u of ['isa', 'jose']) await api().post(`/v1/posts/${p2.id}/like`).set(auth(u)).expect(200);
      const g2 = (await inbox('hugi')).items.find((i: any) => i.postId === p2.id);
      expect(g2.count).toBe(2);
      await api().post('/v1/notifications/read').set(auth('hugi')).send({ ids: [g2.ids[0]] }).expect(204);
      expect((await inbox('hugi')).items.find((i: any) => i.postId === p2.id).read).toBe(false);
      await api().post('/v1/notifications/read').set(auth('hugi')).send({ ids: g2.ids }).expect(204);
      expect((await inbox('hugi')).items.find((i: any) => i.postId === p2.id).read).toBe(true);
    });

    it('alerta de seguridad: contraseña restablecida, sin actor y aunque apague todo y esté en silencio', async () => {
      await api().put('/v1/notifications/preferences').set(auth('isa')).send({ follows: false, likes: false, replies: false, mentions: false, messages: false, push: false, quietStart: 0, quietEnd: 1439 }).expect(200);
      const crypto = require('crypto');
      const raw = 'tok-reset-isa-0123456789abcdef0123456789';
      await db.verificationToken.create({ data: { userId: ids.isa, type: 'PASSWORD_RESET', tokenHash: crypto.createHash('sha256').update(raw).digest('hex'), expiresAt: new Date(Date.now() + 3600_000) } });
      await api().post('/v1/auth/reset-password').send({ token: raw, newPassword: 'nuevaClave123' }).expect(204);
      const sec = (await inbox('isa')).items.filter((i: any) => i.type === 'SECURITY');
      expect(sec).toHaveLength(1);
      expect(sec[0]).toMatchObject({ code: 'PASSWORD_RESET', actor: null, count: 1, link: '/notifications' });
      // y la baja de contraseña dejó a isa sin sesiones: la alerta sigue en su bandeja
      await api().post('/v1/auth/login').set('X-Forwarded-For', `10.4.1.${++ip}`).send({ identifier: 'isa', password: 'nuevaClave123' }).expect(200);
    });

    it('dispositivo nuevo: avisa en el segundo dispositivo distinto, no en el primero ni al repetir', async () => {
      const count = async () => (await db.notification.count({ where: { userId: ids.jose, type: 'SECURITY', code: 'NEW_LOGIN' } }));
      await login('jose', 'phone-1').expect(200); // primera sesión: nada
      expect(await count()).toBe(0);
      await login('jose', 'phone-1').expect(200); // mismo dispositivo
      expect(await count()).toBe(0);
      await login('jose').expect(200); // sin deviceId no se puede saber
      expect(await count()).toBe(0);
      await login('jose', 'tablet-2').expect(200); // dispositivo nuevo
      expect(await count()).toBe(1);
      await login('jose', 'tablet-2').expect(200);
      expect(await count()).toBe(1); // ya no es nuevo
      const alert = (await inbox('jose')).items.find((i: any) => i.type === 'SECURITY');
      expect(alert.code).toBe('NEW_LOGIN');
      expect(alert.actor).toBeNull();
    });

    it('token de sesión reutilizado: se cierran las sesiones y se avisa', async () => {
      const r = (await login('kati', 'dev-k').expect(200)).body;
      const rotated = await api().post('/v1/auth/refresh').send({ refreshToken: r.refreshToken }).expect(200);
      await api().post('/v1/auth/refresh').send({ refreshToken: r.refreshToken }).expect(401); // reutilizado
      await api().post('/v1/auth/refresh').send({ refreshToken: rotated.body.refreshToken }).expect(401);
      const row = await db.notification.findFirst({ where: { userId: ids.kati, code: 'SESSIONS_REVOKED' } });
      expect(row).not.toBeNull();
      await login('kati', 'dev-k').expect(200); // dispositivo conocido: no repite NEW_LOGIN
      expect(await db.notification.count({ where: { userId: ids.kati, code: 'NEW_LOGIN' } })).toBe(0);
    });

    it('los avisos con enlace: respuesta → su hilo; seguidor → su perfil', async () => {
      const p = await mkPost('kati');
      const a = await asset(ids.gabi, { purpose: 'REPLY', durationMs: 3000 });
      const r = await api().post(`/v1/posts/${p.id}/replies`).set(auth('gabi')).set('X-Forwarded-For', `10.4.2.${++ip}`).send({ assetId: a.id }).expect(201);
      const items = (await inbox('kati')).items;
      expect(items.find((i: any) => i.type === 'REPLY').link).toBe(`/replies/${r.body.id}`);
    });
  });

  describe('F11: severidad, ocultado preventivo, sanciones y apelaciones', () => {
    let n = 0;
    let ip = 0;
    const bcrypt = require('bcryptjs');
    const mkPost = (authorKey: string) =>
      db.post.create({
        data: {
          authorId: ids[authorKey], title: `f11-${++n}`, audience: 'PUBLIC', status: 'READY', listenMode: 'UNLIMITED',
          audioKey: `audio/${ids[authorKey]}/f11-${n}.m4a`, durationMs: 5000, segmentsMs: [4000, 1000],
        } as any,
      });
    const withPassword = async (name: string) => {
      const u = await db.user.create({ data: { email: `${name}@test.com`, username: name, passwordHash: await bcrypt.hash('secreto123', 4), termsAcceptedAt: new Date() } });
      ids[name] = u.id;
      tokens[name] = app.get(JwtService).sign({ sub: u.id, role: 'USER' });
    };
    const staff = async (name: string, role: 'MODERATOR' | 'ADMIN') => {
      await seedUser(name);
      await db.user.update({ where: { id: ids[name] }, data: { role } });
      tokens[name] = app.get(JwtService).sign({ sub: ids[name], role });
    };
    const fwd = (r: request.Test) => r.set('X-Forwarded-For', `10.11.0.${++ip}`);
    const report = (as: string, targetType: string, targetId: string, reason = 'SPAM') =>
      api().post('/v1/reports').set(auth(as)).send({ targetType, targetId, reason }).expect(200).then((r) => r.body);
    const resolve = (as: string, id: string, action: string, extra: Record<string, unknown> = {}) =>
      api().post(`/v1/admin/reports/${id}/resolve`).set(auth(as)).send({ action, ...extra });
    const login = (id: string) => fwd(api().post('/v1/auth/login')).send({ identifier: id, password: 'secreto123' });
    const mine = async (as: string) => (await api().get('/v1/sanctions/me').set(auth(as)).expect(200)).body.items;
    const codes = async (name: string) => (await db.notification.findMany({ where: { userId: ids[name], type: 'SECURITY' } })).map((x) => x.code);

    beforeAll(async () => {
      for (const u of ['f11r1', 'f11r2', 'f11r3', 'f11obs']) await seedUser(u);
      for (const u of ['f11tina', 'f11ugo', 'f11vera', 'f11walt', 'f11yola', 'f11zeke']) await withPassword(u);
      await staff('f11mod', 'MODERATOR');
      await staff('f11boss', 'ADMIN');
      await staff('f11boss2', 'ADMIN');
      app.getHttpAdapter().getInstance().set('trust proxy', true);
    });

    it('la severidad sale del motivo, fija el plazo y ordena la cola: lo grave primero aunque sea más nuevo', async () => {
      const spam = await mkPost('f11tina');
      const grave = await mkPost('f11ugo');
      const a = await report('f11r1', 'POST', spam.id, 'SPAM');
      const b = await report('f11r1', 'POST', grave.id, 'ILLEGAL');
      const rows = await db.report.findMany({ where: { id: { in: [a.id, b.id] } } });
      const byId = new Map(rows.map((r) => [r.id, r]));
      expect(byId.get(a.id)!.severity).toBe('MEDIUM');
      expect(byId.get(b.id)!.severity).toBe('CRITICAL');
      const hours = (r: any) => Math.round((r.dueAt.getTime() - r.createdAt.getTime()) / 3_600_000);
      expect(hours(byId.get(a.id))).toBe(48);
      expect(hours(byId.get(b.id))).toBe(1);
      const q = (await api().get('/v1/admin/reports?status=OPEN&limit=50').set(auth('f11mod')).expect(200)).body.items;
      const ia = q.findIndex((x: any) => x.id === a.id);
      const ib = q.findIndex((x: any) => x.id === b.id);
      expect(ib).toBeGreaterThanOrEqual(0);
      expect(ib).toBeLessThan(ia);
      expect(q[ib].severity).toBe('CRITICAL');
      expect(q[ib].overdue).toBe(false);
      // Un plazo vencido se marca.
      await db.report.update({ where: { id: a.id }, data: { dueAt: new Date(Date.now() - 1000) } });
      const q2 = (await api().get('/v1/admin/reports?status=OPEN&limit=50').set(auth('f11mod')).expect(200)).body.items;
      expect(q2.find((x: any) => x.id === a.id).overdue).toBe(true);
    });

    it('una denuncia crítica oculta la publicación al instante; descartarla la devuelve y avisa', async () => {
      const p = await mkPost('f11tina');
      await api().get(`/v1/posts/${p.id}`).set(auth('f11obs')).expect(200);
      const r = await report('f11r1', 'POST', p.id, 'VIOLENCE');
      expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).hiddenAt).not.toBeNull();
      await api().get(`/v1/posts/${p.id}`).set(auth('f11obs')).expect(404);
      expect(await codes('f11tina')).toContain('CONTENT_HIDDEN');
      expect(await db.moderationAction.count({ where: { targetId: p.id, action: 'HIDE_CONTENT' } })).toBe(1);
      await resolve('f11mod', r.id, 'DISMISS').expect(200);
      expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).hiddenAt).toBeNull();
      await api().get(`/v1/posts/${p.id}`).set(auth('f11obs')).expect(200);
      expect(await codes('f11tina')).toContain('CONTENT_RESTORED');
    });

    it('un motivo grave (HIGH) oculta con 2 personas distintas, no con 1; el spam no oculta nunca', async () => {
      const p = await mkPost('f11ugo');
      await report('f11r1', 'POST', p.id, 'HARASSMENT');
      expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).hiddenAt).toBeNull();
      await report('f11r1', 'POST', p.id, 'HARASSMENT'); // la misma persona otra vez no suma
      expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).hiddenAt).toBeNull();
      await report('f11r2', 'POST', p.id, 'HATE');
      expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).hiddenAt).not.toBeNull();
      const s = await mkPost('f11ugo');
      for (const u of ['f11r1', 'f11r2', 'f11r3']) await report(u, 'POST', s.id, 'SPAM');
      expect((await db.post.findUniqueOrThrow({ where: { id: s.id } })).hiddenAt).toBeNull();
    });

    it('advertencia: queda en el historial, avisa, se puede apelar una vez y solo la persona afectada', async () => {
      const p = await mkPost('f11vera');
      const r = await report('f11r1', 'POST', p.id, 'OTHER');
      await resolve('f11mod', r.id, 'WARN_USER', { note: 'tono agresivo' }).expect(200);
      expect(await codes('f11vera')).toContain('SANCTION_WARNING');
      const [w] = await mine('f11vera');
      expect(w).toMatchObject({ type: 'WARNING', reason: 'tono agresivo', active: false, appealable: true, appeal: null });
      expect(await mine('f11obs')).toEqual([]);
      await api().post('/v1/appeals').set(auth('f11obs')).send({ sanctionId: w.id, message: 'No es mía, pero lo intento' }).expect(404);
      await api().post('/v1/appeals').set(auth('f11vera')).send({ sanctionId: w.id, message: 'corto' }).expect(400);
      await api().post('/v1/appeals').set(auth('f11vera')).send({ sanctionId: w.id, message: 'Era una broma entre amigos, no acoso' }).expect(200);
      await api().post('/v1/appeals').set(auth('f11vera')).send({ sanctionId: w.id, message: 'Otra vez la misma apelación' }).expect(409);
      expect((await mine('f11vera'))[0]).toMatchObject({ appealable: false, appeal: { status: 'OPEN' } });
      // Un moderador no avisa a una cuenta del equipo.
      const rs = await report('f11r1', 'USER', ids.f11mod, 'OTHER');
      await resolve('f11boss', rs.id, 'WARN_USER').expect(403);
    });

    it('suspensión temporal: login explica hasta cuándo; al vencer se levanta sola (login y barrido)', async () => {
      const r = await report('f11r1', 'USER', ids.f11walt, 'HARASSMENT');
      await resolve('f11mod', r.id, 'SUSPEND_USER', { days: 3 }).expect(403); // solo administradores
      await resolve('f11boss', r.id, 'SUSPEND_USER', { days: 0 }).expect(400);
      await resolve('f11boss', r.id, 'SUSPEND_USER', { days: 9999 }).expect(400);
      await resolve('f11boss', r.id, 'SUSPEND_USER', { days: 3, note: 'acoso' }).expect(200);
      const blocked = await login('f11walt').expect(403);
      expect(blocked.body).toMatchObject({ code: 'ACCOUNT_SUSPENDED', banned: false });
      const until = new Date(blocked.body.until).getTime();
      expect(until).toBeGreaterThan(Date.now() + 2.9 * 86_400_000);
      expect(until).toBeLessThan(Date.now() + 3.1 * 86_400_000);
      const [s] = await mine('f11boss').catch(() => [] as any[]); // no es suyo: vacío
      expect(s).toBeUndefined();
      const hist = (await api().get(`/v1/admin/users/${ids.f11walt}/sanctions`).set(auth('f11mod')).expect(200)).body.items;
      expect(hist[0]).toMatchObject({ type: 'SUSPENSION', active: true, moderatorId: ids.f11boss });

      // Vence: el siguiente login la levanta y todo vuelve.
      await db.user.update({ where: { id: ids.f11walt }, data: { suspendedUntil: new Date(Date.now() - 1000) } });
      await login('f11walt').expect(200);
      const row = await db.user.findUniqueOrThrow({ where: { id: ids.f11walt } });
      expect([row.suspendedAt, row.deletedAt, row.suspendedUntil]).toEqual([null, null, null]);

      // Y el barrido periódico reactiva sin que la persona entre.
      const r2 = await report('f11r2', 'USER', ids.f11yola, 'HARASSMENT');
      await resolve('f11boss', r2.id, 'SUSPEND_USER', { days: 1 }).expect(200);
      await db.user.update({ where: { id: ids.f11yola }, data: { suspendedUntil: new Date(Date.now() - 1000) } });
      expect(await app.get(SanctionsService).liftExpired()).toBe(1);
      expect((await db.user.findUniqueOrThrow({ where: { id: ids.f11yola } })).suspendedAt).toBeNull();
      // Sin duración no vence nunca por sí sola.
      const r3 = await report('f11r3', 'USER', ids.f11yola, 'HARASSMENT');
      await resolve('f11boss', r3.id, 'SUSPEND_USER').expect(200);
      expect(await app.get(SanctionsService).liftExpired(new Date(Date.now() + 400 * 86_400_000))).toBe(0);
    });

    it('baja permanente: no vence, bloquea el registro y el login; se apela con credenciales y otra persona la revoca', async () => {
      const r = await report('f11r1', 'USER', ids.f11zeke, 'ILLEGAL');
      await resolve('f11mod', r.id, 'BAN_USER').expect(403);
      await resolve('f11boss', r.id, 'BAN_USER', { note: 'material ilegal' }).expect(200);
      const blocked = await login('f11zeke').expect(403);
      expect(blocked.body).toMatchObject({ code: 'ACCOUNT_SUSPENDED', banned: true, until: null });
      await api().post('/v1/auth/register').send({ email: 'f11zeke@test.com', username: 'f11zeke2', password: 'secreto123', acceptTerms: true, birthDate: '1990-05-17' }).expect(409);
      expect(await app.get(SanctionsService).liftExpired(new Date(Date.now() + 999 * 86_400_000))).toBe(0);
      // Aunque alguien manipule la fecha, una baja no se levanta ni por el barrido ni por el login.
      await db.user.update({ where: { id: ids.f11zeke }, data: { suspendedUntil: new Date(Date.now() - 1000) } });
      expect(await app.get(SanctionsService).liftExpired()).toBe(0);
      await login('f11zeke').expect(403);
      expect((await db.user.findUniqueOrThrow({ where: { id: ids.f11zeke } })).suspendedAt).not.toBeNull();

      // Con credenciales: historial y apelación. Sin ellas, nada.
      await fwd(api().post('/v1/appeals/history')).send({ identifier: 'f11zeke', password: 'mala-clave' }).expect(401);
      const hist = (await fwd(api().post('/v1/appeals/history')).send({ identifier: 'f11zeke', password: 'secreto123' }).expect(200)).body.items;
      expect(hist[0]).toMatchObject({ type: 'BAN', active: true, appealable: true });
      await fwd(api().post('/v1/appeals/by-credentials')).send({ identifier: 'f11zeke', password: 'mala-clave', sanctionId: hist[0].id, message: 'Fue un error de mi cuenta' }).expect(401);
      await fwd(api().post('/v1/appeals/by-credentials')).send({ identifier: 'f11zeke', password: 'secreto123', sanctionId: hist[0].id, message: 'Fue un error, hackearon mi cuenta' }).expect(200);

      const open = (await api().get('/v1/admin/appeals?status=OPEN').set(auth('f11mod')).expect(200)).body.items;
      const ap = open.find((a: any) => a.user.username === 'f11zeke');
      expect(ap).toMatchObject({ message: 'Fue un error, hackearon mi cuenta', sanction: { type: 'BAN' } });
      await api().post(`/v1/admin/appeals/${ap.id}/resolve`).set(auth('f11mod')).send({ decision: 'OVERTURNED' }).expect(403); // no es administrador
      await api().post(`/v1/admin/appeals/${ap.id}/resolve`).set(auth('f11boss')).send({ decision: 'OVERTURNED' }).expect(403); // él impuso la baja
      await api().post(`/v1/admin/appeals/${ap.id}/resolve`).set(auth('f11boss2')).send({ decision: 'OVERTURNED', note: 'cuenta comprometida' }).expect(200);
      await api().post(`/v1/admin/appeals/${ap.id}/resolve`).set(auth('f11boss2')).send({ decision: 'UPHELD' }).expect(409);
      await login('f11zeke').expect(200);
      const row = await db.user.findUniqueOrThrow({ where: { id: ids.f11zeke } });
      expect([row.suspendedAt, row.bannedAt]).toEqual([null, null]);
      expect(await codes('f11zeke')).toContain('APPEAL_OVERTURNED');
      expect((await mine('f11zeke'))[0]).toMatchObject({ active: false, appeal: { status: 'OVERTURNED' } });
      expect((await mine('f11zeke'))[0].revokedAt).not.toBeNull();
    });

    it('retirar una publicación queda en el historial; si la apelación prospera vuelve, y si no, sigue retirada', async () => {
      const p = await mkPost('f11tina');
      const q = await mkPost('f11tina');
      const r1 = await report('f11r1', 'POST', p.id, 'OTHER');
      const r2 = await report('f11r1', 'POST', q.id, 'OTHER');
      await resolve('f11mod', r1.id, 'REMOVE_CONTENT', { note: 'engañoso' }).expect(200);
      await resolve('f11mod', r2.id, 'REMOVE_CONTENT').expect(200);
      expect(await codes('f11tina')).toContain('CONTENT_REMOVED');
      await api().get(`/v1/posts/${p.id}`).set(auth('f11obs')).expect(404);
      const items = (await mine('f11tina')).filter((x: any) => x.type === 'REMOVAL');
      expect(items).toHaveLength(2);
      const s1 = items.find((x: any) => x.reason === 'engañoso');
      const s2 = items.find((x: any) => x.id !== s1.id);
      for (const s of [s1, s2]) await api().post('/v1/appeals').set(auth('f11tina')).send({ sanctionId: s.id, message: 'Creo que fue un error' }).expect(200);
      const open = (await api().get('/v1/admin/appeals?status=OPEN&limit=50').set(auth('f11boss')).expect(200)).body.items;
      const a1 = open.find((a: any) => a.sanction.id === s1.id);
      const a2 = open.find((a: any) => a.sanction.id === s2.id);
      await api().post(`/v1/admin/appeals/${a1.id}/resolve`).set(auth('f11boss')).send({ decision: 'OVERTURNED' }).expect(200);
      await api().post(`/v1/admin/appeals/${a2.id}/resolve`).set(auth('f11boss')).send({ decision: 'UPHELD', note: 'sigue incumpliendo' }).expect(200);
      await api().get(`/v1/posts/${p.id}`).set(auth('f11obs')).expect(200);
      await api().get(`/v1/posts/${q.id}`).set(auth('f11obs')).expect(404);
      expect(await codes('f11tina')).toEqual(expect.arrayContaining(['APPEAL_OVERTURNED', 'APPEAL_UPHELD']));
      const after = await mine('f11tina');
      expect(after.find((x: any) => x.id === s2.id)).toMatchObject({ appeal: { status: 'UPHELD' }, appealable: false });
      expect(await db.moderationAction.count({ where: { action: 'RESOLVE_APPEAL', targetId: ids.f11tina } })).toBe(2);
    });

    it('un administrador que restaura la cuenta revoca la suspensión en el historial', async () => {
      const r = await report('f11r1', 'USER', ids.f11ugo, 'HARASSMENT');
      await resolve('f11boss', r.id, 'SUSPEND_USER', { days: 5 }).expect(200);
      await api().post(`/v1/admin/users/${ids.f11ugo}/restore`).set(auth('f11boss')).send({}).expect(204);
      const hist = (await api().get(`/v1/admin/users/${ids.f11ugo}/sanctions`).set(auth('f11boss')).expect(200)).body.items;
      expect(hist.find((x: any) => x.type === 'SUSPENSION')).toMatchObject({ active: false });
      expect(hist.find((x: any) => x.type === 'SUSPENSION').revokedAt).not.toBeNull();
    });

    it('el enlace de los avisos de moderación lleva al historial', async () => {
      const items = (await api().get('/v1/notifications').set(auth('f11vera')).expect(200)).body.items;
      const w = items.find((i: any) => i.code === 'SANCTION_WARNING');
      expect(w.link).toBe('/sanctions');
    });
  });

  describe('F11: edad mínima, menores, cuentas nuevas y normas', () => {
    let ip = 0;
    const fwd = (r: request.Test) => r.set('X-Forwarded-For', `10.12.0.${++ip}`);
    const yearsAgo = (y: number, extraDays = 0) => {
      const d = new Date(Date.now() - extraDays * 86_400_000);
      d.setUTCFullYear(d.getUTCFullYear() - y);
      return d.toISOString().slice(0, 10);
    };
    const signup = (name: string, birthDate?: string) =>
      fwd(api().post('/v1/auth/register')).send({ email: `${name}@test.com`, username: name, password: 'secreto123', acceptTerms: true, ...(birthDate ? { birthDate } : {}) });

    beforeAll(() => { app.getHttpAdapter().getInstance().set('trust proxy', true); });

    it('el registro pide fecha de nacimiento válida y la edad mínima (13): quien no llega no deja ningún dato', async () => {
      await signup('f11edad1').expect(400); // falta
      await signup('f11edad1', '1990-02-31').expect(400); // no existe
      await signup('f11edad1', '2999-01-01').expect(400); // futuro
      await signup('f11edad1', '1800-01-01').expect(400); // demasiado antigua
      await signup('f11edad1', 'ayer').expect(400);
      const under = await signup('f11edad1', yearsAgo(12, -1)).expect(403); // le falta un día para cumplir 13... y 12 años
      expect(under.body).toMatchObject({ code: 'UNDERAGE', minAge: 13 });
      await signup('f11edad1', yearsAgo(13, -1)).expect(403); // cumple 13 mañana
      expect(await db.user.count({ where: { email: 'f11edad1@test.com' } })).toBe(0);
      await signup('f11edad1', yearsAgo(13)).expect(201); // cumple 13 hoy
      const row = await db.user.findUniqueOrThrow({ where: { email: 'f11edad1@test.com' } });
      expect(row.birthDate!.toISOString().slice(0, 10)).toBe(yearsAgo(13));
      // La fecha nunca se expone.
      const me = (await api().get('/v1/auth/me').set({ Authorization: `Bearer ${tokens.ana}` }).expect(200)).body;
      expect(JSON.stringify(me)).not.toContain('birthDate');
    });

    it('login social: una cuenta nueva exige fecha de nacimiento y edad mínima; la conocida no', async () => {
      const idp = (t: string, extra: Record<string, unknown> = {}) => fwd(api().post('/v1/auth/google')).send({ idToken: t, ...extra });
      const tok = await signGoogle({ email: 'f11social@gmail.com', email_verified: true }, 'g-f11');
      expect((await idp(tok, { acceptTerms: true }).expect(400)).body.message).toBe('BIRTHDATE_REQUIRED');
      expect((await idp(tok, { acceptTerms: true, birthDate: yearsAgo(10) }).expect(403)).body.code).toBe('UNDERAGE');
      expect(await db.user.count({ where: { email: 'f11social@gmail.com' } })).toBe(0);
      await idp(tok, { acceptTerms: true, birthDate: yearsAgo(20) }).expect(200);
      await idp(tok).expect(200);
    });

    it('cuentas nuevas publican menos al día (5); una con más de 3 días, hasta 20', async () => {
      await seedUser('f11nueva');
      await db.user.update({ where: { id: ids.f11nueva }, data: { createdAt: new Date() } });
      await seedUser('f11vieja');
      await db.user.update({ where: { id: ids.f11vieja }, data: { createdAt: new Date(Date.now() - 4 * 86_400_000) } });
      const post = async (as: string) => api().post('/v1/posts').set(auth(as)).send({ assetId: (await asset(ids[as])).id });
      for (let i = 0; i < 5; i++) await post('f11nueva').then((r) => expect(r.status).toBe(201));
      const blocked = await post('f11nueva');
      expect(blocked.status).toBe(429);
      expect(blocked.body.message).toMatch(/cuentas nuevas/);
      for (let i = 0; i < 6; i++) await post('f11vieja').then((r) => expect(r.status).toBe(201));
    });

    it('menores: una persona adulta no puede iniciar un chat con quien es menor y no la sigue', async () => {
      for (const u of ['f11adulta', 'f11menor', 'f11menor2', 'f11sinfecha']) await seedUser(u);
      await db.user.update({ where: { id: ids.f11adulta }, data: { birthDate: new Date(yearsAgo(30)) } });
      await db.user.update({ where: { id: ids.f11menor }, data: { birthDate: new Date(yearsAgo(15)) } });
      await db.user.update({ where: { id: ids.f11menor2 }, data: { birthDate: new Date(yearsAgo(16)) } });
      const say = async (as: string, to: string) => {
        const c = (await fwd(api().post('/v1/conversations')).set(auth(as)).send({ username: to }).expect(200)).body;
        const a = await asset(ids[as], { purpose: 'MESSAGE', durationMs: 3000 });
        return fwd(api().post(`/v1/conversations/${c.id}/messages`)).set(auth(as)).send({ assetId: a.id });
      };
      const denied = await say('f11adulta', 'f11menor');
      expect(denied.status).toBe(403);
      expect(denied.body.message).toBe('No puedes enviar mensajes a esta persona'); // igual que un bloqueo: no revela la edad
      expect(await db.message.count({ where: { senderId: ids.f11adulta } })).toBe(0);
      expect((await say('f11menor2', 'f11menor')).status).toBe(201); // entre menores, sí (como solicitud)
      expect((await say('f11sinfecha', 'f11menor')).status).toBe(403); // sin fecha conocida se trata como adulta
      expect((await say('f11menor', 'f11adulta')).status).toBe(201); // un menor sí puede escribir a una persona adulta
      // Si la persona menor la sigue, ya es una relación elegida por ella.
      await db.follow.create({ data: { followerId: ids.f11menor, followingId: ids.f11sinfecha, status: 'ACCEPTED' } });
      expect((await say('f11sinfecha', 'f11menor')).status).toBe(201);
    });

    it('normas de la comunidad: públicas, con versión, edad mínima y página web', async () => {
      const j = (await api().get('/v1/policies/community').expect(200)).body;
      expect(j).toMatchObject({ legalReview: 'PENDING', minAge: 13 });
      expect(j.sections.map((x: any) => x.id)).toEqual(expect.arrayContaining(['respect', 'spam', 'minors', 'appeals']));
      const html = await api().get('/normas').expect(200);
      expect(html.headers['content-type']).toMatch(/text\/html/);
      expect(html.text).toContain('Normas de la comunidad');
      expect(html.text).not.toContain('<script');
    });
  });

  describe('F12: panel administrativo', () => {
    let n = 0;
    const mkPost = (authorKey: string, over: Record<string, unknown> = {}) =>
      db.post.create({
        data: {
          authorId: ids[authorKey], title: `f12-${++n}`, audience: 'PUBLIC', status: 'READY', listenMode: 'UNLIMITED',
          audioKey: `audio/${ids[authorKey]}/f12-${n}.m4a`, durationMs: 5000, segmentsMs: [4000, 1000], ...over,
        } as any,
      });
    const staff = async (name: string, role: 'MODERATOR' | 'ADMIN' | 'SUPERADMIN') => {
      await seedUser(name);
      await db.user.update({ where: { id: ids[name] }, data: { role } });
      tokens[name] = app.get(JwtService).sign({ sub: ids[name], role });
    };
    const get = (as: string, path: string) => api().get(`/v1/admin${path}`).set(auth(as));
    const post = (as: string, path: string, body: object = {}) => api().post(`/v1/admin${path}`).set(auth(as)).send(body);
    const audit = async (action: string) => db.auditLog.count({ where: { action } });
    let ip = 0;
    const fwd = (r: request.Test) => r.set('X-Forwarded-For', `10.13.0.${++ip}`);

    beforeAll(async () => {
      // Estas tablas no cuelgan de User: se vacían para que los conteos no arrastren ejecuciones anteriores.
      await db.$executeRawUnsafe('TRUNCATE "AuditLog", "FeatureFlag", "Incident"');
      for (const u of ['f12user', 'f12autor', 'f12otro']) await seedUser(u);
      await staff('f12mod', 'MODERATOR');
      await staff('f12boss', 'ADMIN');
      await staff('f12root', 'SUPERADMIN');
      app.getHttpAdapter().getInstance().set('trust proxy', true);
    });

    describe('segundo factor (F12.01)', () => {
      beforeAll(() => { process.env.ADMIN_MFA = 'on'; });
      afterAll(() => { process.env.ADMIN_MFA = 'off'; });

      it('sin segundo factor el personal no entra a las rutas del panel; el resto de personas ni al estado', async () => {
        const r = await get('f12boss', '/dashboard').expect(403);
        expect(r.body.code).toBe('MFA_REQUIRED');
        await get('f12mod', '/reports').expect(403); // también la cola de moderación de F11
        await get('f12user', '/mfa').expect(403);
        expect((await get('f12boss', '/mfa').expect(200)).body).toEqual({ enabled: false, required: true });
        await api().get('/v1/admin/dashboard').expect(401);
      });

      it('activar: secreto, código erróneo, código bueno → token con mfa; el secreto no se guarda en claro', async () => {
        await post('f12boss', '/mfa/verify', { code: '123456' }).expect(400); // aún no hay secreto
        const setup = (await post('f12boss', '/mfa/setup').expect(200)).body;
        expect(setup.secret).toMatch(/^[A-Z2-7]{32}$/);
        expect(setup.otpauthUrl).toContain(`secret=${setup.secret}`);
        const stored = (await db.user.findUniqueOrThrow({ where: { id: ids.f12boss } })).mfaSecret!;
        expect(stored).not.toContain(setup.secret);
        await post('f12boss', '/mfa/enable', { code: '000000' }).expect(401);
        await post('f12boss', '/mfa/enable', { code: 'abc' }).expect(400);
        const code = totp(setup.secret, stepAt(Date.now()));
        const ok = (await post('f12boss', '/mfa/enable', { code }).expect(200)).body;
        expect(ok.accessToken).toBeTruthy();
        tokens.f12bossMfa = ok.accessToken;
        await get('f12bossMfa', '/dashboard').expect(200);
        await post('f12boss', '/mfa/setup').expect(409); // ya activo
        // El mismo código no sirve dos veces (ni en la misma ventana).
        await post('f12boss', '/mfa/verify', { code }).expect(401);
        // Uno posterior sí: se pide de nuevo al caducar la sesión.
        const next = totp(setup.secret, stepAt(Date.now()) + 1);
        expect(matchStep(setup.secret, next)).not.toBeNull();
        await post('f12boss', '/mfa/verify', { code: next }).expect(200);
        ids.f12bossSecret = setup.secret as never;
        expect(await audit('MFA_ENABLED')).toBeGreaterThanOrEqual(1);
      });

      it('el token con mfa no salta los roles; solo un SUPERADMIN restablece el factor perdido', async () => {
        await post('f12mod', '/mfa/setup').expect(200);
        const secret = (await post('f12mod', '/mfa/setup').expect(200)).body.secret; // repetible hasta confirmar
        const t = (await post('f12mod', '/mfa/enable', { code: totp(secret, stepAt(Date.now())) }).expect(200)).body.accessToken;
        tokens.f12modMfa = t;
        await get('f12modMfa', '/dashboard').expect(200);
        await get('f12modMfa', '/audit').expect(403); // es de administradores
        await post('f12boss', `/users/${ids.f12mod}/mfa/reset`).expect(403); // el token sin mfa ni siquiera pasa; y no es SUPERADMIN
        await post('f12bossMfa', `/users/${ids.f12mod}/mfa/reset`).expect(403);
        // La persona superadmin también necesita su factor.
        const rs = (await post('f12root', '/mfa/setup').expect(200)).body.secret;
        tokens.f12rootMfa = (await post('f12root', '/mfa/enable', { code: totp(rs, stepAt(Date.now())) }).expect(200)).body.accessToken;
        await post('f12rootMfa', `/users/${ids.f12mod}/mfa/reset`).expect(204);
        const row = await db.user.findUniqueOrThrow({ where: { id: ids.f12mod } });
        expect([row.mfaSecret, row.mfaEnabledAt]).toEqual([null, null]);
        await post('f12mod', '/mfa/setup').expect(200); // puede volver a enrolarse
        expect(await audit('MFA_RESET')).toBe(1);
      });
    });

    it('dashboard: cuenta lo que hay y lo que necesita atención', async () => {
      const before = (await get('f12mod', '/dashboard').expect(200)).body;
      const p = await mkPost('f12autor');
      await db.post.update({ where: { id: p.id }, data: { hiddenAt: new Date() } });
      await db.user.update({ where: { id: ids.f12otro }, data: { suspendedAt: new Date() } });
      const r = await db.report.create({ data: { reporterId: ids.f12user, targetType: 'POST', targetId: p.id, targetOwnerId: ids.f12autor, reason: 'ILLEGAL', severity: 'CRITICAL', dueAt: new Date(Date.now() - 1000) } });
      await db.audioAsset.create({ data: { ownerId: ids.f12autor, purpose: 'POST', status: 'PROCESSING', rawKey: 'raw/s', createdAt: new Date(Date.now() - 3_600_000) } });
      const after = (await get('f12mod', '/dashboard').expect(200)).body;
      expect(after.posts.hidden - before.posts.hidden).toBe(1);
      expect(after.posts.total - before.posts.total).toBe(1);
      expect(after.users.suspended - before.users.suspended).toBe(1);
      expect(after.reports.open - before.reports.open).toBe(1);
      expect(after.reports.overdue - before.reports.overdue).toBe(1);
      expect(after.reports.critical - before.reports.critical).toBe(1);
      expect(after.audio.stuck - before.audio.stuck).toBe(1);
      await db.report.delete({ where: { id: r.id } });
      await db.user.update({ where: { id: ids.f12otro }, data: { suspendedAt: null } });
      await get('f12user', '/dashboard').expect(403);
    });

    it('métricas: una serie por día, con las altas de hoy', async () => {
      const m = (await get('f12mod', '/metrics?days=7').expect(200)).body;
      expect(m.series).toHaveLength(7);
      expect(m.series[6].date).toBe(new Date().toISOString().slice(0, 10));
      expect(m.series[6].users).toBeGreaterThanOrEqual(5);
      expect(m.totals.users).toBe(m.series.reduce((a: number, x: any) => a + x.users, 0));
      await get('f12mod', '/metrics?days=500').expect(400);
    });

    it('usuarios: búsqueda, detalle y cambio de rol solo por superadmin, nunca el propio', async () => {
      const found = (await get('f12mod', '/users?q=f12au').expect(200)).body.items;
      expect(found.map((u: any) => u.username)).toEqual(['f12autor']);
      expect(JSON.stringify(found)).not.toContain('passwordHash');
      expect((await get('f12mod', '/users?role=SUPERADMIN&suspended=false').expect(200)).body.items.every((u: any) => u.role === 'SUPERADMIN')).toBe(true);
      const d = (await get('f12mod', `/users/${ids.f12autor}`).expect(200)).body;
      expect(d).toMatchObject({ username: 'f12autor', counts: { posts: expect.any(Number) } });
      expect(JSON.stringify(d)).not.toContain('mfaSecret');
      await get('f12mod', `/users/00000000-0000-4000-8000-000000000000`).expect(404);

      await post('f12boss', `/users/${ids.f12otro}/role`, { role: 'MODERATOR' }).expect(403);
      await post('f12root', `/users/${ids.f12root}/role`, { role: 'USER' }).expect(403);
      await post('f12root', `/users/${ids.f12otro}/role`, { role: 'GOD' }).expect(400);
      await db.refreshToken.create({ data: { userId: ids.f12otro, tokenHash: 'h-f12', expiresAt: new Date(Date.now() + 1e9) } });
      await post('f12root', `/users/${ids.f12otro}/role`, { role: 'MODERATOR' }).expect(200);
      expect((await db.user.findUniqueOrThrow({ where: { id: ids.f12otro } })).role).toBe('MODERATOR');
      expect(await db.refreshToken.count({ where: { userId: ids.f12otro, revokedAt: null } })).toBe(0);
      expect(await db.auditLog.count({ where: { action: 'ROLE_SET', targetId: ids.f12otro } })).toBe(1);
      // Al quitarle el rol se borra su segundo factor: si vuelve al personal, se enrola de cero.
      await db.user.update({ where: { id: ids.f12otro }, data: { mfaSecret: 'x', mfaEnabledAt: new Date() } });
      await post('f12root', `/users/${ids.f12otro}/role`, { role: 'USER' }).expect(200);
      const demoted = await db.user.findUniqueOrThrow({ where: { id: ids.f12otro } });
      expect([demoted.mfaSecret, demoted.mfaEnabledAt]).toEqual([null, null]);
    });

    it('publicaciones: buscar, ocultar, devolver, retirar y restaurar (solo administradores) con registro', async () => {
      const p = await mkPost('f12autor', { title: 'Reflexión rara f12' });
      expect((await get('f12mod', '/posts?q=rara f12').expect(200)).body.items.map((x: any) => x.id)).toEqual([p.id]);
      await post('f12mod', `/posts/${p.id}/hide`).expect(403);
      await post('f12boss', `/posts/${p.id}/borrar`).expect(400);
      await api().get(`/v1/posts/${p.id}`).set(auth('f12user')).expect(200);
      await post('f12boss', `/posts/${p.id}/hide`, { note: 'revisión' }).expect(200);
      await api().get(`/v1/posts/${p.id}`).set(auth('f12user')).expect(404);
      expect((await get('f12mod', '/posts?state=hidden').expect(200)).body.items.map((x: any) => x.id)).toContain(p.id);
      expect((await get('f12mod', '/posts?state=visible&q=rara f12').expect(200)).body.items).toEqual([]);
      await post('f12boss', `/posts/${p.id}/unhide`).expect(200);
      await api().get(`/v1/posts/${p.id}`).set(auth('f12user')).expect(200);
      await post('f12boss', `/posts/${p.id}/remove`).expect(200);
      expect((await get('f12mod', '/posts?state=removed').expect(200)).body.items.map((x: any) => x.id)).toContain(p.id);
      await api().get(`/v1/posts/${p.id}`).set(auth('f12user')).expect(404);
      await post('f12boss', `/posts/${p.id}/restore`).expect(200);
      await api().get(`/v1/posts/${p.id}`).set(auth('f12user')).expect(200);
      await post('f12boss', `/posts/00000000-0000-4000-8000-000000000000/hide`).expect(404);
      const acts = (await db.auditLog.findMany({ where: { targetId: p.id }, orderBy: { createdAt: 'asc' } })).map((a) => a.action);
      expect(acts).toEqual(['POST_HIDE', 'POST_UNHIDE', 'POST_REMOVE', 'POST_RESTORE']);
    });

    it('almacenamiento y audio: bytes por uso y dueños; fallidos y atascados', async () => {
      await seedUser('f12peso');
      const mk = (status: string, extra: Record<string, unknown> = {}) =>
        db.audioAsset.create({ data: { ownerId: ids.f12peso, purpose: 'POST', status, rawKey: 'raw/p', key: 'k', sizeBytes: 1000, ...extra } as any });
      await mk('READY', { sizeBytes: 2_000_000_000 });
      await mk('READY', { sizeBytes: 2_000_000_000 });
      await mk('READY', { sizeBytes: 1_000_000_000 });
      await mk('READY', { purpose: 'MESSAGE', sizeBytes: 2000 });
      const failed = await mk('FAILED', { error: 'formato no soportado', sizeBytes: null });
      const stuck = await mk('UPLOADING', { createdAt: new Date(Date.now() - 3_600_000), sizeBytes: null });
      const fresh = await mk('UPLOADING', { sizeBytes: null });
      const st = (await get('f12mod', '/storage').expect(200)).body;
      expect(st.topOwners[0]).toMatchObject({ username: 'f12peso', bytes: 5_000_002_000 }); // más que un entero de 32 bits
      expect(st.byPurpose.find((b: any) => b.purpose === 'MESSAGE').bytes).toBeGreaterThanOrEqual(2000);
      expect(st.totalBytes).toBeGreaterThanOrEqual(5_000_002_000);
      const au = (await get('f12mod', '/audio').expect(200)).body;
      expect(au.failed.find((f: any) => f.id === failed.id).error).toBe('formato no soportado');
      expect(au.stuck.map((x: any) => x.id)).toContain(stuck.id);
      expect(au.stuck.map((x: any) => x.id)).not.toContain(fresh.id);
      expect(au.counts.READY).toBeGreaterThanOrEqual(2);
    });

    it('funcionalidades: se habilitan, la app las lee sin sesión y sin notas internas', async () => {
      await api().put('/v1/admin/flags/echo').set(auth('f12mod')).send({ enabled: true }).expect(403);
      await api().put('/v1/admin/flags/Eco!').set(auth('f12boss')).send({ enabled: true }).expect(400);
      await api().put('/v1/admin/flags/echo').set(auth('f12boss')).send({ enabled: 'si' }).expect(400);
      await api().put('/v1/admin/flags/echo').set(auth('f12boss')).send({ enabled: true, note: 'nota interna' }).expect(200);
      await api().put('/v1/admin/flags/min-app-version').set(auth('f12boss')).send({ enabled: true, value: '1.4.0' }).expect(200);
      const cfg = (await api().get('/v1/config').expect(200)).body;
      expect(cfg.flags.echo).toEqual({ enabled: true });
      expect(cfg.flags['min-app-version']).toEqual({ enabled: true, value: '1.4.0' });
      expect(JSON.stringify(cfg)).not.toContain('nota interna');
      await api().put('/v1/admin/flags/echo').set(auth('f12boss')).send({ enabled: false }).expect(200);
      expect((await api().get('/v1/config')).body.flags.echo.enabled).toBe(false);
      expect((await get('f12boss', '/flags').expect(200)).body.items.map((f: any) => f.key)).toEqual(['echo', 'min-app-version']);
      await api().delete('/v1/admin/flags/echo').set(auth('f12boss')).expect(204);
      await api().delete('/v1/admin/flags/echo').set(auth('f12boss')).expect(404);
      expect(await audit('FLAG_SET')).toBe(3);
    });

    it('incidencias: se abren, llevan cronología y una resuelta no se reabre', async () => {
      await post('f12mod', '/incidents', { title: 'Cola de audio lenta', severity: 'HIGH' }).expect(403);
      await post('f12boss', '/incidents', { title: 'x', severity: 'HIGH' }).expect(400);
      const i = (await post('f12boss', '/incidents', { title: 'Cola de audio lenta', severity: 'HIGH', description: 'El worker tarda' }).expect(201)).body;
      expect(i).toMatchObject({ status: 'OPEN', severity: 'HIGH' });
      await api().patch(`/v1/admin/incidents/${i.id}`).set(auth('f12boss')).send({ status: 'MONITORING', note: 'Reiniciamos el worker' }).expect(200);
      const done = (await api().patch(`/v1/admin/incidents/${i.id}`).set(auth('f12boss')).send({ status: 'RESOLVED' }).expect(200)).body;
      expect(done.resolvedAt).not.toBeNull();
      expect(done.timeline.map((t: any) => t.text)).toEqual(['Incidencia abierta', 'Estado: OPEN → MONITORING', 'Reiniciamos el worker', 'Estado: MONITORING → RESOLVED']);
      await api().patch(`/v1/admin/incidents/${i.id}`).set(auth('f12boss')).send({ status: 'OPEN' }).expect(409);
      expect((await get('f12mod', '/incidents?status=OPEN').expect(200)).body.items.find((x: any) => x.id === i.id)).toBeUndefined();
      expect((await get('f12mod', '/incidents').expect(200)).body.items.find((x: any) => x.id === i.id)).toBeTruthy();
      expect((await get('f12mod', '/dashboard').expect(200)).body.incidents.open).toBeGreaterThanOrEqual(0);
    });

    it('la página /admin se sirve con el panel completo y su script es JavaScript válido', async () => {
      const page = await api().get('/admin').expect(200);
      for (const w of ['Resumen', 'Funcionalidades', 'Incidencias', 'Auditoría', 'segundo factor']) expect(page.text).toContain(w);
      const script = /<script>([\s\S]*)<\/script>/.exec(page.text)![1];
      expect(() => new Function(script)).not.toThrow();
      expect(page.headers['content-security-policy']).toContain("default-src 'none'");
    });

    it('auditoría: solo administradores; filtra por acción y por persona; también las acciones de moderación', async () => {
      await get('f12mod', '/audit').expect(403);
      const all = (await get('f12boss', '/audit?limit=100').expect(200)).body.items;
      expect(all.length).toBeGreaterThan(5);
      expect(all[0].at >= all[all.length - 1].at).toBe(true);
      const onlyHide = (await get('f12boss', '/audit?action=POST_HIDE').expect(200)).body.items;
      expect(onlyHide.length).toBeGreaterThanOrEqual(1);
      expect(onlyHide.every((x: any) => x.action === 'POST_HIDE' && x.actorId === ids.f12boss)).toBe(true);
      expect((await get('f12boss', `/audit?actorId=${ids.f12root}`).expect(200)).body.items.every((x: any) => x.actorId === ids.f12root)).toBe(true);
      const page1 = (await get('f12boss', '/audit?limit=2').expect(200)).body;
      expect(page1.items).toHaveLength(2);
      const page2 = (await get('f12boss', `/audit?limit=2&cursor=${page1.nextCursor}`).expect(200)).body;
      expect(page2.items.map((x: any) => x.id)).not.toContain(page1.items[0].id);
      const mod = (await get('f12boss', '/audit?source=moderation&limit=5').expect(200)).body;
      expect(mod.items[0]).toHaveProperty('actorId');
      await get('f12boss', '/audit?source=otra').expect(400);
    });
  });

  describe('F11 técnico: control de acceso, formatos, cabeceras y auditoría', () => {
    let ip = 0;
    const fwd = (r: request.Test) => r.set('X-Forwarded-For', `10.14.0.${++ip}`);
    const UUID = '00000000-0000-4000-8000-000000000000';

    beforeAll(() => { app.getHttpAdapter().getInstance().set('trust proxy', true); });

    /** Rutas (método + ruta) que registró Nest, sin las de documentación. */
    const routes = () => {
      const stack = (app.getHttpAdapter().getInstance() as any)._router.stack as any[];
      const out: { method: string; path: string }[] = [];
      for (const l of stack) {
        if (!l.route) continue;
        for (const m of Object.keys(l.route.methods)) out.push({ method: m, path: l.route.path as string });
      }
      return out;
    };

    // Rutas que de verdad son públicas. Todo lo demás debe responder 401 sin sesión: una ruta nueva sin guarda
    // hace fallar esta prueba, y quien la añada tiene que justificarla aquí.
    const PUBLIC = new Set([
      'POST /v1/auth/register', 'POST /v1/auth/login', 'POST /v1/auth/refresh', 'POST /v1/auth/logout',
      'POST /v1/auth/google', 'POST /v1/auth/apple', 'POST /v1/auth/verify-email', 'POST /v1/auth/forgot-password', 'POST /v1/auth/reset-password',
      'POST /v1/appeals/history', 'POST /v1/appeals/by-credentials', // la persona suspendida no puede iniciar sesión
      'GET /v1/policies/community', 'GET /v1/config',
      'GET /v1/health', 'GET /v1/health/ready', 'GET /health', 'GET /health/ready', 'GET /admin', 'GET /normas',
      'GET /verify-email', 'GET /reset-password', // páginas web de los correos: el token va en la URL
      // HLS: el reproductor no manda cabeceras; las autoriza el token firmado `t` (se comprueba abajo).
      'GET /v1/playback/:sid/seg/:file', 'GET /v1/playback/:sid/index.m3u8',
    ]);
    // Públicas con sesión opcional: lo que se ve depende de quién mire (visibilidad), no de tener sesión.
    const OPTIONAL = /^GET \/v1\/(users\/:username|users\/:username\/(posts|followers|following)|posts\/:id|posts\/:id\/(replies|echoes)|posts\/categories|posts\/hashtag\/:tag|users\/search|replies\/:id|replies\/:id\/thread|hashtags\/:tag\/posts|categories|feed\/discover|search\/.*|users\/:username\/voice-bio)$/;

    it('toda ruta que no es pública exige sesión (401 sin token)', async () => {
      const all = routes();
      expect(all.length).toBeGreaterThan(100);
      const open: string[] = [];
      const unexpected: string[] = [];
      for (const { method, path } of all) {
        const key = `${method.toUpperCase()} ${path}`;
        if (PUBLIC.has(key) || path.includes('docs')) continue;
        const url = path.replace(/:[A-Za-z]+/g, UUID);
        const res = await fwd((api() as any)[method](url)).send(method === 'get' ? undefined : {});
        if (res.status === 401) continue;
        if (OPTIONAL.test(key)) { open.push(key); continue; }
        unexpected.push(`${key} → ${res.status}`);
      }
      expect(unexpected).toEqual([]);
      // Las de sesión opcional no filtran nada privado: un anónimo no ve cuentas ni publicaciones privadas (ver pruebas de visibilidad).
      expect(open.length).toBeGreaterThan(0);
    });

    it('HLS: sin el token firmado no hay lista ni fragmentos', async () => {
      await fwd(api().get(`/v1/playback/${UUID}/index.m3u8`)).expect(401);
      await fwd(api().get(`/v1/playback/${UUID}/seg/0.ts`)).expect(401);
      await fwd(api().get(`/v1/playback/${UUID}/seg/0.ts?t=basura`)).expect(401);
    });

    it('el personal y los administradores no se confunden con personas usuarias (403 con sesión sin rol)', async () => {
      const staffRoutes = routes().filter((r) => r.path.startsWith('/v1/admin/') && !r.path.startsWith('/v1/admin/mfa'));
      expect(staffRoutes.length).toBeGreaterThan(20);
      for (const { method, path } of staffRoutes) {
        const res = await fwd((api() as any)[method](path.replace(/:[A-Za-z]+/g, UUID)).set(auth('ana'))).send(method === 'get' ? undefined : {});
        expect([`${method} ${path}`, res.status]).toEqual([`${method} ${path}`, 403]);
      }
    });

    it('formato real (F11.05): un ejecutable con Content-Type de audio se rechaza, se borra y queda como fallido', async () => {
      const mk = async (bytes: Buffer) => {
        const up = (await api().post('/v1/audio/uploads').set(auth('ana')).send({ purpose: 'POST', contentType: 'audio/mp4', sizeBytes: bytes.length }).expect(201)).body;
        objects.set(`raw/${ids.ana}/${up.id}`, bytes);
        return up.id as string;
      };
      const bad = await mk(Buffer.concat([Buffer.from('MZ\x90\0\x03\0\0\0'), Buffer.alloc(40)]));
      const res = await api().post(`/v1/audio/uploads/${bad}/complete`).set(auth('ana')).expect(400);
      expect(res.body.message).toBe('El archivo no es un audio válido');
      expect(objects.has(`raw/${ids.ana}/${bad}`)).toBe(false);
      const row = await db.audioAsset.findUniqueOrThrow({ where: { id: bad } });
      expect([row.status, row.error]).toEqual(['FAILED', 'El archivo no es un audio válido']);
      // El job no se encola de verdad: el API de CI no tiene Redis.
      const enqueue = jest.spyOn(app.get(AudioQueue), 'enqueue').mockResolvedValue(undefined);
      const good = await mk(Buffer.concat([Buffer.from('\0\0\0\x18ftypM4A \0\0\0\0'), Buffer.alloc(40)]));
      const ok = await api().post(`/v1/audio/uploads/${good}/complete`).set(auth('ana'));
      expect(ok.status).toBeLessThan(300);
      expect(enqueue).toHaveBeenCalledTimes(1);
      enqueue.mockRestore();
    });

    it('cabeceras de seguridad en toda respuesta, también en errores', async () => {
      for (const res of [await api().get('/v1/health'), await api().get('/v1/posts/' + UUID), await api().get('/v1/policies/community')]) {
        expect(res.headers['x-content-type-options']).toBe('nosniff');
        expect(res.headers['x-frame-options']).toBe('DENY');
        expect(res.headers['strict-transport-security']).toContain('max-age=');
        expect(res.headers['referrer-policy']).toBe('no-referrer');
        expect(res.headers['x-powered-by']).toBeUndefined();
      }
      // El panel conserva su propia CSP.
      expect((await api().get('/admin')).headers['content-security-policy']).toContain("frame-ancestors 'none'");
    });

    it('FORCE_HTTPS: HTTP plano se rechaza con 426, HTTPS pasa y la salud queda exenta', async () => {
      process.env.FORCE_HTTPS = '1';
      try {
        const plain = await fwd(api().get('/v1/policies/community')).expect(426);
        expect(plain.body.code).toBe('HTTPS_REQUIRED');
        await fwd(api().get('/v1/policies/community')).set('X-Forwarded-Proto', 'https').expect(200);
        await fwd(api().get('/v1/health')).expect(200);
      } finally { delete process.env.FORCE_HTTPS; }
    });

    it('auditoría de operaciones sensibles (F11.07): cierre de sesiones, reutilización de token y borrado de cuenta', async () => {
      const reg = await fwd(api().post('/v1/auth/register')).send({ email: 'f11tec1@test.com', username: 'f11tec1', password: 'secreto123', acceptTerms: true, birthDate: '1990-05-17' }).expect(201);
      ids.f11tec1 = reg.body.user.id;
      const login = () => fwd(api().post('/v1/auth/login')).send({ identifier: 'f11tec1', password: 'secreto123', deviceId: 'tec-1' });
      const r = (await login().expect(200)).body;
      const rotated = await fwd(api().post('/v1/auth/refresh')).send({ refreshToken: r.refreshToken }).expect(200);
      await fwd(api().post('/v1/auth/refresh')).send({ refreshToken: r.refreshToken }).expect(401); // reutilizado
      const acts = async () => (await db.auditLog.findMany({ where: { actorId: ids.f11tec1 }, orderBy: { createdAt: 'asc' } })).map((a) => a.action);
      expect(await acts()).toEqual(expect.arrayContaining(['REFRESH_TOKEN_REUSE']));
      const again = (await login().expect(200)).body;
      await api().post('/v1/auth/logout-all').set({ Authorization: `Bearer ${again.accessToken}` }).expect((x) => { if (x.status >= 300) throw new Error(`logout-all ${x.status}`); });
      expect(await acts()).toContain('SESSIONS_CLOSED_ALL');
      const third = (await login().expect(200)).body;
      await api().delete('/v1/auth/account').set({ Authorization: `Bearer ${third.accessToken}` }).expect((x) => { if (x.status >= 300) throw new Error(`delete ${x.status}`); });
      expect(await acts()).toContain('ACCOUNT_DELETED');
      const entry = await db.auditLog.findFirstOrThrow({ where: { actorId: ids.f11tec1, action: 'ACCOUNT_DELETED' } });
      expect(JSON.stringify(entry)).not.toMatch(/secreto123|refreshToken|hash/i); // nada secreto en el registro
      void rotated;
    });

    it('cuentas nuevas: 5 conversaciones nuevas al día; una con antigüedad, hasta 20', async () => {
      for (let i = 0; i < 6; i++) await seedUser(`f11dest${i}`);
      const reg = await fwd(api().post('/v1/auth/register')).send({ email: 'f11nuevo@test.com', username: 'f11nuevo', password: 'secreto123', acceptTerms: true, birthDate: '1990-05-17' }).expect(201);
      ids.f11nuevo = reg.body.user.id; tokens.f11nuevo = reg.body.accessToken;
      const open = (as: string, to: string) => fwd(api().post('/v1/conversations')).set(auth(as)).send({ username: to });
      for (let i = 0; i < 5; i++) await open('f11nuevo', `f11dest${i}`).expect(200);
      const blocked = await open('f11nuevo', 'f11dest5').expect(429);
      expect(blocked.body.message).toMatch(/cuentas nuevas/);
      await db.user.update({ where: { id: ids.f11nuevo }, data: { createdAt: new Date(Date.now() - 10 * 86_400_000) } });
      await open('f11nuevo', 'f11dest5').expect(200);
    });
  });
});

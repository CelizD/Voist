/**
 * Pipeline completo con servicios reales: API (Nest) + PostgreSQL + Redis/BullMQ + almacenamiento S3 compatible
 * (MinIO en CI) + el worker FFmpeg como proceso independiente.
 * Requiere: workers/audio compilado (npm run build), ffmpeg, Redis, S3 y PostgreSQL.
 */
import { CreateBucketCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { ChildProcess, execFileSync, spawn } from 'child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import request from 'supertest';

const env = {
  JWT_SECRET: 'pipeline-secret',
  REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  S3_ENDPOINT: process.env.S3_ENDPOINT ?? 'http://localhost:9000',
  S3_BUCKET: process.env.S3_BUCKET ?? 'voist-audio',
  S3_ACCESS_KEY: process.env.S3_ACCESS_KEY ?? 'voist',
  S3_SECRET_KEY: process.env.S3_SECRET_KEY ?? 'voist-secret',
  S3_REGION: 'us-east-1',
};
Object.assign(process.env, env);
process.env.DATABASE_URL ??= 'postgresql://voist:voist@localhost:5432/voist';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { AppModule } = require('../src/app.module');

const WORKER = resolve(__dirname, '../../../workers/audio/dist/main.js');

describe('pipeline de audio (API + Redis + S3 + worker + PostgreSQL)', () => {
  let app: INestApplication;
  let worker: ChildProcess;
  const db = new PrismaClient();
  const s3 = new S3Client({
    region: env.S3_REGION, endpoint: env.S3_ENDPOINT, forcePathStyle: true,
    credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY },
  });
  const dir = mkdtempSync(join(tmpdir(), 'voist-pipe-'));
  const api = () => request(app.getHttpServer());
  let token: string;
  let userId: string;

  const sine = (name: string, seconds: number) => {
    const f = join(dir, name);
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, f], { stdio: 'ignore' });
    return f;
  };

  /** Flujo del cliente: pedir URL firmada → PUT directo al almacenamiento → complete → sondear estado. */
  async function upload(file: string, contentType: string, purpose: string) {
    const bytes = readFileSync(file);
    const auth = { Authorization: `Bearer ${token}` };
    const created = await api().post('/v1/audio/uploads').set(auth)
      .send({ purpose, contentType, sizeBytes: bytes.length }).expect(201);
    const put = await fetch(created.body.uploadUrl, { method: 'PUT', headers: created.body.headers, body: bytes });
    expect(put.status).toBe(200);
    const done = await api().post(`/v1/audio/uploads/${created.body.id}/complete`).set(auth);
    if (done.status === 400) {
      // La API lee los primeros bytes (F11.05) y lo rechaza antes de encolar nada.
      const st = await api().get(`/v1/audio/${created.body.id}`).set(auth).expect(200);
      return { id: created.body.id as string, ...st.body };
    }
    expect(done.status).toBe(200);
    for (let i = 0; i < 60; i++) {
      const st = await api().get(`/v1/audio/${created.body.id}`).set(auth).expect(200);
      if (st.body.status === 'READY' || st.body.status === 'FAILED') return { id: created.body.id as string, ...st.body };
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('Timeout esperando el procesamiento');
  }

  const exists = (key: string) =>
    s3.send(new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: key })).then((r) => r.ContentLength ?? 0, () => null);

  beforeAll(async () => {
    await s3.send(new CreateBucketCommand({ Bucket: env.S3_BUCKET })).catch(() => undefined);
    await db.$executeRawUnsafe('TRUNCATE "User" CASCADE');

    worker = spawn('node', [WORKER], { env: { ...process.env, ...env } });
    await new Promise<void>((ok, fail) => {
      const t = setTimeout(() => fail(new Error('El worker no arrancó')), 20000);
      worker.stdout!.on('data', (d) => d.toString().includes('worker listo') && (clearTimeout(t), ok()));
      worker.stderr!.on('data', (d) => process.stderr.write(`[worker] ${d}`));
      worker.on('exit', (c) => fail(new Error(`worker terminó (${c})`)));
    });

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    await app.init();
    const reg = await api().post('/v1/auth/register')
      .send({ email: 'pipe@test.com', username: 'pipe', password: 'secreto123', acceptTerms: true, birthDate: '1990-05-17' }).expect(201);
    token = reg.body.accessToken;
    userId = reg.body.user.id;
  });

  afterAll(async () => {
    worker?.removeAllListeners('exit');
    worker?.kill('SIGTERM');
    await app?.close();
    await db.$disconnect();
  });

  it('procesa un audio real: comprime, mide, genera waveform, borra el original y permite publicar', async () => {
    const file = sine('ok.wav', 3);
    const res = await upload(file, 'audio/wav', 'POST');
    expect(res.status).toBe('READY');
    expect(res.durationMs).toBeGreaterThan(2700);
    expect(res.durationMs).toBeLessThan(3400);
    expect(res.waveform).toHaveLength(64);

    const asset = await db.audioAsset.findUniqueOrThrow({ where: { id: res.id } });
    expect(asset.key).toBe(`audio/${userId}/${res.id}.m4a`);
    const processed = await exists(asset.key!);
    expect(processed).not.toBeNull();
    expect(processed!).toBeLessThan(readFileSync(file).length); // AAC 64 kbps pesa menos que el WAV
    expect(await exists(asset.rawKey)).toBeNull(); // el original no se conserva

    const post = await api().post('/v1/posts').set({ Authorization: `Bearer ${token}` })
      .send({ assetId: res.id, title: 'De extremo a extremo', hashtags: ['voist'] }).expect(201);
    expect(post.body.durationMs).toBe(res.durationMs);
    await api().get(`/v1/posts/${post.body.id}`).expect(200);
  });

  it('OneListen de extremo a extremo: el worker fragmenta, la API entrega a ritmo real y los bytes son audio válido', async () => {
    const res = await upload(sine('largo20.wav', 20), 'audio/wav', 'POST');
    expect(res.status).toBe('READY');
    const asset = await db.audioAsset.findUniqueOrThrow({ where: { id: res.id } });
    expect(asset.segmentsMs.length).toBeGreaterThanOrEqual(5);
    expect(Math.abs(asset.segmentsMs.reduce((a, b) => a + b, 0) - res.durationMs)).toBeLessThan(300);
    const prefix = asset.key!.replace(/\.m4a$/, '');
    expect(await exists(`${prefix}/seg_000.ts`)).toBeGreaterThan(0);
    expect(await exists(`${prefix}/seg_004.ts`)).toBeGreaterThan(0);

    const post = await api().post('/v1/posts').set({ Authorization: `Bearer ${token}` })
      .send({ assetId: res.id, title: 'Una sola vez', listenMode: 'ONE_LISTEN' }).expect(201);
    expect(JSON.stringify(post.body)).not.toMatch(/segmentsMs|audio\//);

    const reg = await api().post('/v1/auth/register')
      .send({ email: 'oyente@test.com', username: 'oyente', password: 'secreto123', acceptTerms: true, birthDate: '1990-05-17' }).expect(201);
    const played = await api().post(`/v1/posts/${post.body.id}/play`)
      .set({ Authorization: `Bearer ${reg.body.accessToken}` }).send({ deviceId: 'device-pipeline' }).expect(200);
    expect(played.body.mode).toBe('ONE_LISTEN');

    const playlist = await api().get(played.body.playlistUrl).expect(200);
    expect(playlist.text).toContain('seg/0.ts');
    expect(playlist.text).not.toContain('seg/3.ts');
    const base = played.body.playlistUrl.replace('index.m3u8', '');
    const lt: string = played.body.playlistUrl.split('?t=')[1];
    const seg = await api().get(`${base.split('?')[0]}seg/0.ts?t=${lt}`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    const f = join(dir, 'seg0.ts');
    writeFileSync(f, seg.body as Buffer);
    const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name:format=duration', '-of', 'csv=p=0', f]).toString();
    expect(probe).toContain('aac');
    expect(Number(probe.trim().split('\n').pop())).toBeGreaterThan(3.5);
    // Descargar el final de golpe no funciona.
    await api().get(`${base.split('?')[0]}seg/4.ts?t=${lt}`).expect(429);
  });

  it('recorte: el worker deja solo el tramo elegido y rechaza un recorte fuera del audio', async () => {
    const auth = { Authorization: `Bearer ${token}` };
    const bytes = readFileSync(sine('trim10.wav', 10));
    const up = async (trim: Record<string, number>) => {
      const created = await api().post('/v1/audio/uploads').set(auth)
        .send({ purpose: 'POST', contentType: 'audio/wav', sizeBytes: bytes.length, ...trim }).expect(201);
      await fetch(created.body.uploadUrl, { method: 'PUT', headers: created.body.headers, body: bytes });
      await api().post(`/v1/audio/uploads/${created.body.id}/complete`).set(auth).expect(200);
      for (let i = 0; i < 60; i++) {
        const st = await api().get(`/v1/audio/${created.body.id}`).set(auth).expect(200);
        if (st.body.status === 'READY' || st.body.status === 'FAILED') return st.body;
        await new Promise((r) => setTimeout(r, 500));
      }
      throw new Error('Timeout');
    };
    const ok = await up({ trimStartMs: 2000, trimEndMs: 5000 });
    expect(ok.status).toBe('READY');
    expect(ok.durationMs).toBeGreaterThan(2700);
    expect(ok.durationMs).toBeLessThan(3400);
    const bad = await up({ trimStartMs: 8000, trimEndMs: 20000 });
    expect(bad.status).toBe('FAILED');
    expect(bad.error).toMatch(/Recorte/);
    // La API rechaza de entrada un recorte absurdo.
    await api().post('/v1/audio/uploads').set(auth)
      .send({ purpose: 'POST', contentType: 'audio/wav', sizeBytes: 100, trimStartMs: 5000, trimEndMs: 5100 }).expect(400);
  });

  it('rechaza un archivo con cabecera de audio pero contenido corrupto (el worker lo marca FAILED sin reintentos) y borra el original', async () => {
    const f = join(dir, 'falso.wav');
    writeFileSync(f, Buffer.concat([Buffer.from('RIFF\x00\x10\x00\x00WAVE'), Buffer.from('esto no es audio '.repeat(50))]));
    const res = await upload(f, 'audio/wav', 'POST');
    expect(res.status).toBe('FAILED');
    expect(res.error).toMatch(/no v[aá]lido|audio/i);
    const asset = await db.audioAsset.findUniqueOrThrow({ where: { id: res.id } });
    expect(await exists(asset.rawKey)).toBeNull();
  });

  it('rechaza en la API un archivo que no es audio (F11.05) y borra el original', async () => {
    const f = join(dir, 'texto.wav');
    writeFileSync(f, 'esto no es audio '.repeat(50));
    const res = await upload(f, 'audio/wav', 'POST');
    expect(res.status).toBe('FAILED');
    const asset = await db.audioAsset.findUniqueOrThrow({ where: { id: res.id } });
    expect(await exists(asset.rawKey)).toBeNull();
  });

  it('rechaza un audio más largo que el límite de su propósito (bio de voz: 30 s)', async () => {
    const res = await upload(sine('largo.wav', 40), 'audio/wav', 'VOICE_BIO');
    expect(res.status).toBe('FAILED');
    expect(res.error).toContain('30s');
  });

  it('complete sin haber subido el archivo es un error y no encola nada', async () => {
    const auth = { Authorization: `Bearer ${token}` };
    const created = await api().post('/v1/audio/uploads').set(auth)
      .send({ purpose: 'POST', contentType: 'audio/wav', sizeBytes: 1000 }).expect(201);
    await api().post(`/v1/audio/uploads/${created.body.id}/complete`).set(auth).expect(400);
  });

  it('perfil con almacenamiento real: foto (PUT firmado → complete → URL firmada) y bio de voz reproducible', async () => {
    const auth = { Authorization: `Bearer ${token}` };
    // Foto: un PNG válido mínimo (1×1).
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const up = await api().post('/v1/users/me/avatar/upload-url').set(auth)
      .send({ contentType: 'image/png', sizeBytes: png.length }).expect(201);
    const put = await fetch(up.body.uploadUrl, { method: 'PUT', headers: up.body.headers, body: png });
    expect(put.status).toBe(200);
    await api().post('/v1/users/me/avatar/complete').set(auth).send({ key: up.body.key }).expect(200);
    const profile = await api().get('/v1/users/pipe').expect(200);
    expect(profile.body.hasAvatar).toBe(true);
    const img = await fetch(profile.body.avatarUrl);
    expect(img.status).toBe(200);
    expect(Buffer.from(await img.arrayBuffer()).equals(png)).toBe(true);

    // Reemplazar la foto borra la anterior del almacenamiento.
    const up2 = await api().post('/v1/users/me/avatar/upload-url').set(auth)
      .send({ contentType: 'image/png', sizeBytes: png.length }).expect(201);
    await fetch(up2.body.uploadUrl, { method: 'PUT', headers: up2.body.headers, body: png });
    await api().post('/v1/users/me/avatar/complete').set(auth).send({ key: up2.body.key }).expect(200);
    expect(await exists(up.body.key)).toBeNull();
    // Un archivo que no es imagen se rechaza y no se conserva.
    const bad = await api().post('/v1/users/me/avatar/upload-url').set(auth)
      .send({ contentType: 'image/png', sizeBytes: 20 }).expect(201);
    await fetch(bad.body.uploadUrl, { method: 'PUT', headers: bad.body.headers, body: Buffer.from('no soy una imagen!!') });
    await api().post('/v1/users/me/avatar/complete').set(auth).send({ key: bad.body.key }).expect(400);
    expect(await exists(bad.body.key)).toBeNull();
    await api().delete('/v1/users/me/avatar').set(auth).expect(204);
    expect(await exists(up2.body.key)).toBeNull();

    // Bio de voz: se procesa como audio y el perfil entrega una URL con el audio.
    const bio = await upload(sine('bio.wav', 4), 'audio/wav', 'VOICE_BIO');
    expect(bio.status).toBe('READY');
    await api().patch('/v1/users/me').set(auth).send({ voiceBioAssetId: bio.id }).expect(200);
    const p2 = await api().get('/v1/users/pipe').expect(200);
    expect(p2.body.voiceBio.durationMs).toBe(bio.durationMs);
    const audio = await fetch(p2.body.voiceBio.url);
    expect(audio.status).toBe(200);
    expect((await audio.arrayBuffer()).byteLength).toBeGreaterThan(1000);
  });
});

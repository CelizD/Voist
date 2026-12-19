import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { UnrecoverableError, Worker } from 'bullmq';
import { createReadStream, createWriteStream } from 'fs';
import { mkdir, mkdtemp, readdir, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { pipeline } from 'stream/promises';
import { Readable } from 'stream';
import { AudioRejectedError, processAudio, segmentAudio } from './processor';

/** Contrato con la API (apps/api/src/audio/audio.constants.ts). */
export const QUEUE = 'audio-process';
export interface AudioJob { assetId: string; rawKey: string; outKey: string; maxSeconds: number; segment?: boolean; trimStartMs?: number; trimEndMs?: number }
export interface AudioJobResult { key: string; durationMs: number; waveform: number[]; segmentsMs?: number[] }

const env = (k: string, d?: string) => {
  const v = process.env[k] ?? d;
  if (!v) throw new Error(`Falta la variable ${k}`);
  return v;
};

const bucket = env('S3_BUCKET', 'voist-audio');
const s3 = new S3Client({
  region: env('S3_REGION', 'us-east-1'),
  endpoint: process.env.S3_ENDPOINT,
  forcePathStyle: !!process.env.S3_ENDPOINT,
  credentials: { accessKeyId: env('S3_ACCESS_KEY'), secretAccessKey: env('S3_SECRET_KEY') },
});

async function handle(job: { data: AudioJob }): Promise<AudioJobResult> {
  const { rawKey, outKey, maxSeconds, segment, trimStartMs, trimEndMs } = job.data;
  const trim = trimStartMs !== undefined && trimEndMs !== undefined ? { startMs: trimStartMs, endMs: trimEndMs } : undefined;
  const dir = await mkdtemp(join(tmpdir(), 'voist-'));
  const input = join(dir, 'in');
  const output = join(dir, 'out.m4a');
  try {
    const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: rawKey }));
    await pipeline(obj.Body as Readable, createWriteStream(input));
    let res;
    try {
      res = await processAudio(input, output, maxSeconds, trim);
    } catch (e) {
      // Un audio inválido o demasiado largo no mejora al reintentar.
      if (e instanceof AudioRejectedError) throw new UnrecoverableError(e.message);
      throw e;
    }
    await s3.send(new PutObjectCommand({
      Bucket: bucket, Key: outKey, Body: createReadStream(output), ContentType: 'audio/mp4',
    }));
    let segmentsMs: number[] | undefined;
    if (segment) {
      // Fragmentos para OneListen: `<clave sin extensión>/seg_NNN.ts`.
      const segDir = join(dir, 'segs');
      await mkdir(segDir);
      segmentsMs = await segmentAudio(output, segDir);
      const prefix = outKey.replace(/\.m4a$/, '');
      for (const f of (await readdir(segDir)).filter((n) => n.endsWith('.ts'))) {
        await s3.send(new PutObjectCommand({
          Bucket: bucket, Key: `${prefix}/${f}`, Body: createReadStream(join(segDir, f)), ContentType: 'video/mp2t',
        }));
      }
    }
    return { key: outKey, ...res, segmentsMs };
  } finally {
    // El original nunca se conserva, haya ido bien o mal.
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: rawKey })).catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
}

const redis = new URL(env('REDIS_URL', 'redis://localhost:6379'));
const worker = new Worker<AudioJob, AudioJobResult>(QUEUE, handle, {
  connection: { host: redis.hostname, port: Number(redis.port || 6379) },
  concurrency: Number(process.env.WORKER_CONCURRENCY ?? 2),
});

worker.on('failed', (job, err) => {
  // Un rechazo de validación no se reintenta.
  console.error(`[audio] job ${job?.id} falló: ${err.message}`);
});
worker.on('error', (err) => console.error('[audio] error', err));
console.log('[audio] worker listo');

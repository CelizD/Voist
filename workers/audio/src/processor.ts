import { spawn } from 'child_process';
import { readFile } from 'fs/promises';
import { join } from 'path';

export const WAVEFORM_BARS = 64;

export interface ProcessResult {
  durationMs: number;
  waveform: number[];
}

/** Duración objetivo de cada fragmento servido en OneListen (F06). */
export const SEGMENT_SECONDS = 4;

/** Duraciones (ms) de cada fragmento a partir de una lista de reproducción HLS. */
export function parseSegmentDurations(m3u8: string): number[] {
  return [...m3u8.matchAll(/#EXTINF:([\d.]+)/g)].map((m) => Math.round(Number(m[1]) * 1000));
}

/**
 * Corta el audio ya procesado en fragmentos MPEG-TS/AAC de ~4 s (sin recodificar) dentro de outDir:
 * seg_000.ts, seg_001.ts… Devuelve la duración de cada uno.
 */
export async function segmentAudio(input: string, outDir: string): Promise<number[]> {
  const playlist = join(outDir, 'index.m3u8');
  await run('ffmpeg', [
    '-y', '-i', input, '-c', 'copy', '-f', 'hls', '-hls_time', String(SEGMENT_SECONDS), '-hls_list_size', '0',
    '-hls_playlist_type', 'vod', '-hls_segment_type', 'mpegts',
    '-hls_segment_filename', join(outDir, 'seg_%03d.ts'), playlist,
  ]);
  const durations = parseSegmentDurations(await readFile(playlist, 'utf8'));
  if (durations.length === 0) throw new Error('No se generaron fragmentos');
  return durations;
}

export class AudioRejectedError extends Error {}

function run(cmd: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => err.push(d));
    p.on('error', reject);
    p.on('close', (code) =>
      code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`${cmd} salió con ${code}: ${Buffer.concat(err).toString().slice(-300)}`)),
    );
  });
}

/** Valida que el archivo tenga pista de audio y devuelve su duración en segundos. */
export async function probeDuration(input: string): Promise<number> {
  let info: { streams?: { codec_type: string }[]; format?: { duration?: string } };
  try {
    info = JSON.parse(
      (await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', input])).toString(),
    );
  } catch {
    throw new AudioRejectedError('Archivo no válido');
  }
  if (!info.streams?.some((s) => s.codec_type === 'audio')) throw new AudioRejectedError('El archivo no contiene audio');
  const d = Number(info.format?.duration);
  if (!Number.isFinite(d) || d <= 0) throw new AudioRejectedError('Duración no válida');
  return d;
}

/** Barras 0–100 a partir del pico de cada tramo del audio decodificado (mono, 8 kHz). */
export function computeWaveform(pcm: Buffer, bars = WAVEFORM_BARS): number[] {
  const samples = Math.floor(pcm.length / 2);
  if (samples === 0) return new Array(bars).fill(0);
  const peaks = new Array(bars).fill(0);
  for (let b = 0; b < bars; b++) {
    const start = Math.floor((b * samples) / bars);
    const end = Math.max(start + 1, Math.floor(((b + 1) * samples) / bars));
    let peak = 0;
    for (let i = start; i < end && i < samples; i++) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i * 2)));
    peaks[b] = peak;
  }
  const max = Math.max(...peaks);
  return peaks.map((p) => (max === 0 ? 0 : Math.round((p / max) * 100)));
}

/**
 * F04.09/.11/.12/.13: valida, normaliza el volumen, comprime a AAC mono 64 kbps y genera la forma de onda.
 * Rechaza audios que superen maxSeconds.
 */
export interface Trim { startMs: number; endMs: number }

/**
 * Valida el recorte contra la duración real del archivo (la app no es de fiar) y devuelve
 * [inicio, duración] en segundos. Un fin que pase del final (hasta 0,5 s de margen de medición) se ajusta.
 */
export function resolveTrim(trim: Trim, durationSeconds: number): { start: number; length: number } {
  const start = trim.startMs / 1000;
  const end = Math.min(trim.endMs / 1000, durationSeconds);
  if (trim.startMs < 0 || trim.endMs <= trim.startMs || start >= durationSeconds || trim.endMs / 1000 > durationSeconds + 0.5) {
    throw new AudioRejectedError('Recorte fuera del audio');
  }
  if (end - start < 1) throw new AudioRejectedError('El recorte debe durar al menos 1 s');
  return { start, length: end - start };
}

export async function processAudio(input: string, output: string, maxSeconds: number, trim?: Trim): Promise<ProcessResult> {
  const duration = await probeDuration(input);
  const cut = trim ? resolveTrim(trim, duration) : undefined;
  if ((cut ? cut.length : duration) > maxSeconds + 1) throw new AudioRejectedError(`Duración máxima: ${maxSeconds}s`);

  await run('ffmpeg', [
    '-y', '-i', input, ...(cut ? ['-ss', String(cut.start), '-t', String(cut.length)] : []), '-vn', '-ac', '1', '-ar', '44100',
    '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11',
    '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', output,
  ]);
  const pcm = await run('ffmpeg', ['-v', 'error', '-i', output, '-ac', '1', '-ar', '8000', '-f', 's16le', '-']);
  const finalDuration = await probeDuration(output);
  return { durationMs: Math.round(finalDuration * 1000), waveform: computeWaveform(pcm) };
}

import { AudioPurpose } from '@prisma/client';

/** Contrato con workers/audio (src/main.ts). */
export const AUDIO_QUEUE = 'audio-process';
export interface AudioJob { assetId: string; rawKey: string; outKey: string; maxSeconds: number; segment?: boolean; trimStartMs?: number; trimEndMs?: number }
export interface AudioJobResult { key: string; durationMs: number; waveform: number[]; segmentsMs?: number[] }

/** Límites iniciales del plan (pág. 49): configurables, no sagrados. */
export const MAX_SECONDS: Record<AudioPurpose, number> = {
  POST: 300,
  REPLY: 120,
  MESSAGE: 300,
  VOICE_BIO: 30,
};
/** Un recorte debe dejar al menos esto. */
export const MIN_TRIM_MS = 1000;
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const UPLOAD_URL_TTL_S = 600;

export const ALLOWED_CONTENT_TYPES = [
  'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/aac', 'audio/mpeg',
  'audio/wav', 'audio/x-wav', 'audio/webm', 'audio/ogg',
];

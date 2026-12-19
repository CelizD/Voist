/**
 * Validación real de formato (F11.05): el `Content-Type` lo declara quien sube y no vale como prueba. Se miran los
 * primeros bytes del archivo y solo pasan contenedores de audio conocidos; después, el worker comprueba con ffprobe
 * que hay una pista de audio decodificable. Nada de lo subido se sirve sin pasar por el worker.
 */
export type AudioKind = 'mp4' | 'ogg' | 'wav' | 'flac' | 'mp3' | 'aac' | 'webm' | 'amr';

export const SNIFF_BYTES = 16;

export function sniffAudio(b: Buffer): AudioKind | null {
  if (b.length < 4) return null;
  const ascii = (from: number, to: number) => b.subarray(from, to).toString('latin1');
  if (b.length >= 12 && ascii(4, 8) === 'ftyp') return 'mp4'; // m4a, 3gp, mp4
  if (ascii(0, 4) === 'OggS') return 'ogg';
  if (b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'wav';
  if (ascii(0, 4) === 'fLaC') return 'flac';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
  if (ascii(0, 5) === '#!AMR') return 'amr';
  if (ascii(0, 3) === 'ID3') return 'mp3';
  // Sincronía de trama MPEG/ADTS: 11 bits a 1. La capa (bits 1-2 del segundo byte) distingue MP3 de AAC.
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return (b[1] & 0x06) === 0 ? 'aac' : 'mp3';
  return null;
}

import { sniffAudio } from './sniff';

const b = (...parts: (string | number[])[]) => Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p))));

describe('sniffAudio (F11.05)', () => {
  it('reconoce los contenedores de audio admitidos', () => {
    expect(sniffAudio(b([0, 0, 0, 0x18], 'ftypM4A ', [0, 0, 0, 0]))).toBe('mp4');
    expect(sniffAudio(b('OggS', [0, 2, 0, 0, 0, 0, 0, 0]))).toBe('ogg');
    expect(sniffAudio(b('RIFF', [0x24, 0, 0, 0], 'WAVEfmt '))).toBe('wav');
    expect(sniffAudio(b('fLaC', [0, 0, 0, 0x22]))).toBe('flac');
    expect(sniffAudio(b([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]))).toBe('webm');
    expect(sniffAudio(b('#!AMR\n', [0, 0, 0, 0]))).toBe('amr');
    expect(sniffAudio(b('ID3', [4, 0, 0, 0, 0, 0, 0, 0]))).toBe('mp3');
    expect(sniffAudio(b([0xff, 0xfb, 0x90, 0x00]))).toBe('mp3'); // MPEG-1 capa III
    expect(sniffAudio(b([0xff, 0xf1, 0x50, 0x80]))).toBe('aac'); // ADTS
  });

  it('rechaza lo que se hace pasar por audio', () => {
    expect(sniffAudio(b('MZ', [0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0]))).toBeNull(); // ejecutable
    expect(sniffAudio(b('%PDF-1.7\n%âãÏÓ'))).toBeNull();
    expect(sniffAudio(b('<html><script>alert(1)</script>'))).toBeNull();
    expect(sniffAudio(b([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]))).toBeNull(); // JPEG
    expect(sniffAudio(b('RIFF', [0x24, 0, 0, 0], 'AVI LIST'))).toBeNull(); // RIFF que no es WAVE
    expect(sniffAudio(b('abc'))).toBeNull(); // demasiado corto
    expect(sniffAudio(Buffer.alloc(0))).toBeNull();
    expect(sniffAudio(b([0xff, 0x00, 0, 0]))).toBeNull(); // sin sincronía
  });
});

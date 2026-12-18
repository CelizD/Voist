import { execFileSync } from 'child_process';
import { mkdtempSync, existsSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AudioRejectedError, computeWaveform, processAudio } from './processor';

const dir = mkdtempSync(join(tmpdir(), 'voist-audio-'));
const sine = (name: string, seconds: number) => {
  const f = join(dir, name);
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, f], { stdio: 'ignore' });
  return f;
};

describe('computeWaveform', () => {
  it('normaliza a 0–100 con el número de barras pedido', () => {
    const pcm = Buffer.alloc(2000);
    for (let i = 0; i < 1000; i++) pcm.writeInt16LE(i < 500 ? 1000 : 4000, i * 2);
    const w = computeWaveform(pcm, 4);
    expect(w).toHaveLength(4);
    expect(Math.max(...w)).toBe(100);
    expect(w[0]).toBeLessThan(w[3]);
  });
  it('silencio da todo ceros', () => {
    expect(computeWaveform(Buffer.alloc(400), 8).every((v) => v === 0)).toBe(true);
  });
});

describe('processAudio (ffmpeg real)', () => {
  it('comprime, mide duración y genera waveform', async () => {
    const out = join(dir, 'out.m4a');
    const res = await processAudio(sine('a.wav', 2), out, 30);
    expect(existsSync(out)).toBe(true);
    expect(res.durationMs).toBeGreaterThan(1800);
    expect(res.durationMs).toBeLessThan(2400);
    expect(res.waveform).toHaveLength(64);
  });
  it('rechaza audios más largos que el límite', async () => {
    await expect(processAudio(sine('b.wav', 5), join(dir, 'b.m4a'), 2)).rejects.toBeInstanceOf(AudioRejectedError);
  });
  it('rechaza archivos que no son audio', async () => {
    const f = join(dir, 'x.bin');
    writeFileSync(f, 'esto no es audio');
    await expect(processAudio(f, join(dir, 'x.m4a'), 30)).rejects.toBeInstanceOf(AudioRejectedError);
  });
});

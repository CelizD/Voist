import { execFileSync } from 'child_process';
import { mkdtempSync, existsSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { readdirSync } from 'fs';
import { AudioRejectedError, computeWaveform, parseSegmentDurations, processAudio, resolveTrim, segmentAudio } from './processor';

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

describe('segmentAudio (F06)', () => {
  it('lee las duraciones de una lista HLS', () => {
    expect(parseSegmentDurations('#EXTM3U\n#EXTINF:4.017056,\nseg_000.ts\n#EXTINF:2.5,\nseg_001.ts\n')).toEqual([4017, 2500]);
  });
  it('corta en fragmentos de ~4 s cuya suma coincide con la duración', async () => {
    const out = join(dir, 'seg.m4a');
    const res = await processAudio(sine('c.wav', 10), out, 30);
    const segDir = join(dir, 'segs');
    require('fs').mkdirSync(segDir);
    const segs = await segmentAudio(out, segDir);
    expect(segs.length).toBe(3);
    expect(readdirSync(segDir).filter((f) => f.endsWith('.ts'))).toHaveLength(3);
    expect(segs[0]).toBeGreaterThan(3500);
    expect(segs[0]).toBeLessThan(4500);
    expect(Math.abs(segs.reduce((a, b) => a + b, 0) - res.durationMs)).toBeLessThan(300);
  });
});

describe('recorte (F04.06)', () => {
  it('resolveTrim valida contra la duración real', () => {
    expect(resolveTrim({ startMs: 1000, endMs: 4000 }, 10)).toEqual({ start: 1, length: 3 });
    expect(resolveTrim({ startMs: 8000, endMs: 10300 }, 10).length).toBeCloseTo(2, 5); // pasa 0,3 s: se ajusta
    for (const t of [
      { startMs: -1, endMs: 3000 }, { startMs: 3000, endMs: 3000 }, { startMs: 2000, endMs: 2500 }, // < 1 s
      { startMs: 0, endMs: 11000 }, { startMs: 10000, endMs: 12000 },
    ]) expect(() => resolveTrim(t, 10)).toThrow(AudioRejectedError);
  });
  it('recorta de verdad: la salida dura lo elegido y el límite se aplica al recortado', async () => {
    const out = join(dir, 'trim.m4a');
    const res = await processAudio(sine('t.wav', 10), out, 30, { startMs: 2000, endMs: 5000 });
    expect(res.durationMs).toBeGreaterThan(2700);
    expect(res.durationMs).toBeLessThan(3400);
    // 10 s sin recorte superan el límite de 5 s; recortado a 3 s sí cabe.
    await expect(processAudio(sine('t2.wav', 10), join(dir, 'x.m4a'), 5)).rejects.toBeInstanceOf(AudioRejectedError);
    const ok = await processAudio(sine('t3.wav', 10), join(dir, 'y.m4a'), 5, { startMs: 0, endMs: 3000 });
    expect(ok.durationMs).toBeLessThan(3500);
    await expect(
      processAudio(sine('t4.wav', 10), join(dir, 'z.m4a'), 30, { startMs: 5000, endMs: 20000 }),
    ).rejects.toBeInstanceOf(AudioRejectedError);
  });
});

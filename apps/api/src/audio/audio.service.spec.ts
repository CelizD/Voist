import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AudioService } from './audio.service';

function setup() {
  const prisma: any = {
    audioAsset: {
      create: jest.fn().mockResolvedValue({ id: 'a1' }),
      update: jest.fn().mockImplementation(async ({ data }: any) => ({ id: 'a1', ...data })),
      findUnique: jest.fn(), updateMany: jest.fn(),
    },
  };
  const storage: any = { presignPut: jest.fn().mockResolvedValue('https://s3/put'), size: jest.fn(), head: jest.fn().mockResolvedValue(Buffer.from('\0\0\0\x18ftypM4A \0\0\0\0')), remove: jest.fn() };
  const queue: any = { enqueue: jest.fn(), listen: jest.fn() };
  return { prisma, storage, queue, svc: new AudioService(prisma, storage, queue) };
}
const asset = (over = {}) => ({
  id: 'a1', ownerId: 'u1', purpose: 'VOICE_BIO', status: 'UPLOADING', rawKey: 'raw/u1/a1', sizeBytes: 1000, ...over,
});

describe('AudioService', () => {
  it('crea la subida con clave privada por usuario y límite del propósito', async () => {
    const { storage, svc } = setup();
    const res = await svc.createUpload('u1', { purpose: 'VOICE_BIO', contentType: 'audio/mp4', sizeBytes: 1000 } as any);
    expect(storage.presignPut).toHaveBeenCalledWith('raw/u1/a1', 'audio/mp4', 1000);
    expect(res).toMatchObject({ id: 'a1', uploadUrl: 'https://s3/put', maxSeconds: 30 });
  });

  it('complete: encola con el límite correcto y pasa a PROCESSING', async () => {
    const { prisma, storage, queue, svc } = setup();
    prisma.audioAsset.findUnique.mockResolvedValue(asset());
    storage.size.mockResolvedValue(1000);
    const res = await svc.complete('u1', 'a1');
    expect(queue.enqueue).toHaveBeenCalledWith({
      assetId: 'a1', rawKey: 'raw/u1/a1', outKey: 'audio/u1/a1.m4a', maxSeconds: 30,
    });
    expect(res.status).toBe('PROCESSING');
  });

  it('complete: falla si el archivo no se subió o el tamaño no coincide', async () => {
    const { prisma, storage, svc } = setup();
    prisma.audioAsset.findUnique.mockResolvedValue(asset());
    storage.size.mockResolvedValue(null);
    await expect(svc.complete('u1', 'a1')).rejects.toBeInstanceOf(BadRequestException);
    storage.size.mockResolvedValue(999);
    await expect(svc.complete('u1', 'a1')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('complete: un archivo que no empieza como audio se rechaza, se borra y nunca se encola (F11.05)', async () => {
    const { prisma, storage, queue, svc } = setup();
    prisma.audioAsset.findUnique.mockResolvedValue(asset());
    storage.size.mockResolvedValue(1000);
    storage.head.mockResolvedValue(Buffer.from('MZ\x90\x00\x03\x00\x00\x00ejecutable.exe')); // un .exe con Content-Type de audio
    await expect(svc.complete('u1', 'a1')).rejects.toThrow(/no es un audio válido/);
    expect(queue.enqueue).not.toHaveBeenCalled();
    expect(storage.remove).toHaveBeenCalledWith(expect.stringContaining('raw/'));
    expect(prisma.audioAsset.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) }));
  });

  it('complete es idempotente y no reencola', async () => {
    const { prisma, queue, svc } = setup();
    prisma.audioAsset.findUnique.mockResolvedValue(asset({ status: 'PROCESSING' }));
    await svc.complete('u1', 'a1');
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('un audio ajeno se ve como inexistente', async () => {
    const { prisma, svc } = setup();
    prisma.audioAsset.findUnique.mockResolvedValue(asset({ ownerId: 'otro' }));
    await expect(svc.get('u1', 'a1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('aplica resultado y fallo del worker', async () => {
    const { prisma, svc } = setup();
    await svc.applyResult('a1', { key: 'audio/u1/a1.m4a', durationMs: 5000, waveform: [1] });
    expect(prisma.audioAsset.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'READY', durationMs: 5000 });
    await svc.applyFailure('a1', 'Duración máxima: 30s');
    expect(prisma.audioAsset.updateMany.mock.calls[1][0].data).toMatchObject({ status: 'FAILED' });
  });

  describe('recorte', () => {
    const up = (extra: object, purpose = 'POST') =>
      ({ purpose, contentType: 'audio/mp4', sizeBytes: 1000, ...extra }) as any;

    it('guarda el recorte y lo pasa al worker', async () => {
      const { prisma, storage, queue, svc } = setup();
      await svc.createUpload('u1', up({ trimStartMs: 2000, trimEndMs: 9000 }));
      expect(prisma.audioAsset.create.mock.calls[0][0].data).toMatchObject({ trimStartMs: 2000, trimEndMs: 9000 });
      prisma.audioAsset.findUnique.mockResolvedValue(asset({ purpose: 'POST', trimStartMs: 2000, trimEndMs: 9000 }));
      storage.size.mockResolvedValue(1000);
      await svc.complete('u1', 'a1');
      expect(queue.enqueue).toHaveBeenCalledWith(expect.objectContaining({ trimStartMs: 2000, trimEndMs: 9000, segment: true }));
    });

    it('sin recorte no manda campos de recorte', async () => {
      const { prisma, storage, queue, svc } = setup();
      prisma.audioAsset.findUnique.mockResolvedValue(asset({ trimStartMs: null, trimEndMs: null }));
      storage.size.mockResolvedValue(1000);
      await svc.complete('u1', 'a1');
      expect(queue.enqueue.mock.calls[0][0]).not.toHaveProperty('trimStartMs');
    });

    it('rechaza recortes incompletos, de menos de 1 s o más largos que el límite del propósito', async () => {
      const { svc } = setup();
      await expect(svc.createUpload('u1', up({ trimStartMs: 1000 }))).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc.createUpload('u1', up({ trimStartMs: 1000, trimEndMs: 1500 }))).rejects.toBeInstanceOf(BadRequestException);
      // Bio de voz: máx. 30 s
      await expect(svc.createUpload('u1', up({ trimStartMs: 0, trimEndMs: 31_000 }, 'VOICE_BIO'))).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc.createUpload('u1', up({ trimStartMs: 0, trimEndMs: 30_000 }, 'VOICE_BIO'))).resolves.toBeDefined();
    });
  });
});

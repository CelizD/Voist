import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ProfilesService } from './profiles.service';

const user = (id: string, over = {}) => ({ id, username: id, isPrivate: false, ...over });

function setup() {
  const prisma: any = {
    user: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]), update: jest.fn() },
    follow: {
      findUnique: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn(),
      deleteMany: jest.fn(), updateMany: jest.fn(), count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
    block: { count: jest.fn().mockResolvedValue(0), upsert: jest.fn(), deleteMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    mute: { upsert: jest.fn(), deleteMany: jest.fn() },
    audioAsset: { findUnique: jest.fn() },
    $transaction: jest.fn().mockResolvedValue([]),
  };
  return { prisma, svc: new ProfilesService(prisma) };
}

describe('ProfilesService', () => {
  it('seguir a un perfil público queda ACCEPTED', async () => {
    const { prisma, svc } = setup();
    prisma.user.findFirst.mockResolvedValue(user('bob'));
    prisma.follow.findUnique.mockResolvedValue(null);
    await expect(svc.follow('ana', 'bob')).resolves.toEqual({ status: 'ACCEPTED' });
  });

  it('seguir a un perfil privado queda PENDING', async () => {
    const { prisma, svc } = setup();
    prisma.user.findFirst.mockResolvedValue(user('bob', { isPrivate: true }));
    prisma.follow.findUnique.mockResolvedValue(null);
    await expect(svc.follow('ana', 'bob')).resolves.toEqual({ status: 'PENDING' });
    expect(prisma.follow.create.mock.calls[0][0].data.status).toBe('PENDING');
  });

  it('no permite seguirse a uno mismo', async () => {
    const { prisma, svc } = setup();
    prisma.user.findFirst.mockResolvedValue(user('ana'));
    await expect(svc.follow('ana', 'ana')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('un usuario bloqueado ve el perfil como inexistente', async () => {
    const { prisma, svc } = setup();
    prisma.user.findFirst.mockResolvedValue(user('bob'));
    prisma.block.count.mockResolvedValue(1);
    await expect(svc.getProfile('ana', 'bob')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('las listas de un perfil privado solo las ven seguidores aceptados', async () => {
    const { prisma, svc } = setup();
    prisma.user.findFirst.mockResolvedValue(user('bob', { isPrivate: true }));
    prisma.follow.findUnique.mockResolvedValue({ status: 'PENDING' });
    await expect(svc.listFollowers('ana', 'bob')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.listFollowers(undefined, 'bob')).rejects.toBeInstanceOf(ForbiddenException);
    prisma.follow.findUnique.mockResolvedValue({ status: 'ACCEPTED' });
    await expect(svc.listFollowers('ana', 'bob')).resolves.toEqual({ items: [], nextCursor: null });
  });

  it('bloquear elimina los follows en ambos sentidos', async () => {
    const { prisma, svc } = setup();
    prisma.user.findFirst.mockResolvedValue(user('bob'));
    await svc.block('ana', 'bob');
    expect(prisma.follow.deleteMany).toHaveBeenCalledWith({
      where: { OR: [{ followerId: 'ana', followingId: 'bob' }, { followerId: 'bob', followingId: 'ana' }] },
    });
    expect(prisma.$transaction).toHaveBeenCalled();
  });

  it('aceptar y rechazar solicitudes', async () => {
    const { prisma, svc } = setup();
    prisma.follow.findUnique.mockResolvedValue({ status: 'PENDING' });
    await svc.resolveRequest('bob', 'ana', true);
    expect(prisma.follow.update).toHaveBeenCalled();
    await svc.resolveRequest('bob', 'ana', false);
    expect(prisma.follow.delete).toHaveBeenCalled();
    prisma.follow.findUnique.mockResolvedValue(null);
    await expect(svc.resolveRequest('bob', 'zed', true)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('hacer público el perfil acepta las solicitudes pendientes', async () => {
    const { prisma, svc } = setup();
    prisma.user.update.mockResolvedValue(user('bob'));
    await svc.updateMe('bob', { isPrivate: false });
    expect(prisma.follow.updateMany).toHaveBeenCalledWith({
      where: { followingId: 'bob', status: 'PENDING' }, data: { status: 'ACCEPTED' },
    });
  });

  it('las sugerencias rellenan con usuarios recientes si no hay amigos de amigos', async () => {
    const { prisma, svc } = setup();
    prisma.user.findMany.mockResolvedValue([user('nuevo')]);
    const res = await svc.suggestions('ana', 5);
    expect(res).toEqual([user('nuevo')]);
  });

  it('la búsqueda ignora términos de menos de 2 caracteres', async () => {
    const { svc } = setup();
    await expect(svc.search('ana', '@a')).resolves.toEqual([]);
  });

  it('la bio de voz solo acepta un audio propio, listo y del propósito correcto', async () => {
    const { prisma, svc } = setup();
    prisma.user.update.mockResolvedValue(user('ana'));
    const ok = { ownerId: 'ana', purpose: 'VOICE_BIO', status: 'READY', key: 'audio/ana/x.m4a' };
    prisma.audioAsset.findUnique.mockResolvedValue(ok);
    await svc.updateMe('ana', { voiceBioAssetId: 'x' });
    expect(prisma.user.update.mock.calls[0][0].data.voiceBioKey).toBe('audio/ana/x.m4a');
    for (const bad of [{ ownerId: 'otro' }, { purpose: 'POST' }, { status: 'PROCESSING' }]) {
      prisma.audioAsset.findUnique.mockResolvedValue({ ...ok, ...bad });
      await expect(svc.updateMe('ana', { voiceBioAssetId: 'x' })).rejects.toBeInstanceOf(BadRequestException);
    }
    await svc.updateMe('ana', { voiceBioAssetId: null });
    expect(prisma.user.update.mock.calls[1][0].data.voiceBioKey).toBeNull();
  });
});

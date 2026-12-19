import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ProfilesService } from './profiles.service';

const user = (id: string, over = {}) => ({ id, username: id, isPrivate: false, ...over });

function setup() {
  const prisma: any = {
    user: { findFirst: jest.fn(), findUnique: jest.fn().mockResolvedValue({ avatarKey: null }), findMany: jest.fn().mockResolvedValue([]), update: jest.fn() },
    follow: {
      findUnique: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn(),
      deleteMany: jest.fn(), updateMany: jest.fn(), count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
    block: { count: jest.fn().mockResolvedValue(0), upsert: jest.fn(), deleteMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    mute: { upsert: jest.fn(), deleteMany: jest.fn() },
    audioAsset: { findUnique: jest.fn(), findFirst: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn().mockResolvedValue([]),
  };
  const storage: any = {
    presignGet: jest.fn().mockResolvedValue('https://s3/x?sig'), presignPut: jest.fn().mockResolvedValue('https://s3/put'),
    size: jest.fn(), getBuffer: jest.fn(), remove: jest.fn().mockResolvedValue(undefined),
  };
  const notifications: any = { notify: jest.fn().mockResolvedValue(undefined) };
  return { prisma, storage, notifications, svc: new ProfilesService(prisma, storage, notifications) };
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

  describe('foto de perfil', () => {
    const uid = '11111111-1111-4111-8111-111111111111';
    const key = `avatars/${uid}/22222222-2222-4222-8222-222222222222.png`;
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

    it('la URL de subida es de un solo objeto del usuario y rechaza formatos y tamaños inválidos', async () => {
      const { svc, storage } = setup();
      const r = await svc.createAvatarUpload(uid, 'image/png', 1000);
      expect(r.key).toMatch(new RegExp(`^avatars/${uid}/[0-9a-f-]{36}\\.png$`));
      expect(storage.presignPut).toHaveBeenCalledWith(r.key, 'image/png', 1000);
      await expect(svc.createAvatarUpload(uid, 'image/gif', 1000)).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc.createAvatarUpload(uid, 'image/png', 3 * 1024 * 1024)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('completar guarda la clave, borra la foto anterior y no devuelve la clave', async () => {
      const { svc, prisma, storage } = setup();
      storage.size.mockResolvedValue(PNG.length);
      storage.getBuffer.mockResolvedValue(PNG);
      prisma.user.findUnique.mockResolvedValue({ avatarKey: 'avatars/old.jpg' });
      const r = await svc.completeAvatar(uid, key);
      expect(prisma.user.update.mock.calls[0][0].data).toEqual({ avatarKey: key });
      expect(storage.remove).toHaveBeenCalledWith('avatars/old.jpg');
      expect(JSON.stringify(r)).not.toContain('avatars/');
    });

    it('rechaza claves ajenas, objetos ausentes y archivos que no son la imagen declarada', async () => {
      const { svc, prisma, storage } = setup();
      await expect(svc.completeAvatar(uid, `avatars/otro/22222222-2222-4222-8222-222222222222.png`)).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc.completeAvatar(uid, `avatars/${uid}/../x.png`)).rejects.toBeInstanceOf(BadRequestException);
      storage.size.mockResolvedValue(null);
      await expect(svc.completeAvatar(uid, key)).rejects.toBeInstanceOf(BadRequestException);
      storage.size.mockResolvedValue(10);
      storage.getBuffer.mockResolvedValue(Buffer.from('MZ-no-es-imagen'));
      await expect(svc.completeAvatar(uid, key)).rejects.toBeInstanceOf(BadRequestException);
      expect(storage.remove).toHaveBeenCalledWith(key); // no se conserva
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('un JPEG subido como .png no pasa', async () => {
      const { svc, storage } = setup();
      storage.size.mockResolvedValue(10);
      storage.getBuffer.mockResolvedValue(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]));
      await expect(svc.completeAvatar(uid, key)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('quitar la foto la borra del almacenamiento', async () => {
      const { svc, prisma, storage } = setup();
      prisma.user.findUnique.mockResolvedValue({ avatarKey: key });
      await svc.removeAvatar(uid);
      expect(prisma.user.update.mock.calls[0][0].data).toEqual({ avatarKey: null });
      expect(storage.remove).toHaveBeenCalledWith(key);
    });
  });
});

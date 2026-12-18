import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/** Círculo cercano: lista de personas que pueden ver las publicaciones con audiencia CLOSE_CIRCLE. */
@Injectable()
export class CloseCircleService {
  constructor(private readonly prisma: PrismaService) {}

  private async target(ownerId: string, username: string) {
    const user = await this.prisma.user.findFirst({
      where: { username: username.toLowerCase(), deletedAt: null }, select: { id: true, username: true },
    });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    if (user.id === ownerId) throw new BadRequestException('No puedes añadirte a ti mismo');
    const blocked = await this.prisma.block.count({
      where: { OR: [{ blockerId: ownerId, blockedId: user.id }, { blockerId: user.id, blockedId: ownerId }] },
    });
    if (blocked) throw new NotFoundException('Usuario no encontrado');
    return user;
  }

  async add(ownerId: string, username: string) {
    const u = await this.target(ownerId, username);
    await this.prisma.closeFriend.upsert({
      where: { ownerId_friendId: { ownerId, friendId: u.id } },
      create: { ownerId, friendId: u.id },
      update: {},
    });
  }

  async remove(ownerId: string, username: string) {
    const user = await this.prisma.user.findFirst({ where: { username: username.toLowerCase() }, select: { id: true } });
    if (user) await this.prisma.closeFriend.deleteMany({ where: { ownerId, friendId: user.id } });
  }

  async list(ownerId: string) {
    const rows = await this.prisma.closeFriend.findMany({
      where: { ownerId, friend: { deletedAt: null } },
      select: { friend: { select: { id: true, username: true, displayName: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => r.friend);
  }
}

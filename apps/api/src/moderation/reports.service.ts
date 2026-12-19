import { BadRequestException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, ReportReason, ReportTarget } from '@prisma/client';
import { PostsService } from '../posts/posts.service';
import { PrismaService } from '../prisma/prisma.service';

export const MAX_REPORTS_PER_DAY = 20;

/** Denuncias de las personas usuarias. Solo se puede denunciar lo que se puede ver (o lo recibido en un chat propio). */
@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Devuelve el autor de lo denunciado o lanza 404 / 400. */
  private async ownerOf(userId: string, type: ReportTarget, id: string): Promise<string> {
    let ownerId: string | undefined;
    switch (type) {
      case 'POST':
        ownerId = (await this.prisma.post.findFirst({ where: { AND: [{ id }, PostsService.visibleWhere(userId)] }, select: { authorId: true } }))?.authorId;
        break;
      case 'REPLY':
        ownerId = (await this.prisma.reply.findFirst({
          where: { id, deletedAt: null, author: { deletedAt: null }, post: PostsService.visibleWhere(userId) }, select: { authorId: true },
        }))?.authorId;
        break;
      case 'MESSAGE':
        // Se puede denunciar aunque se haya bloqueado después: es justo cuando más hace falta.
        ownerId = (await this.prisma.message.findFirst({
          where: { id, deletedAt: null, conversation: { OR: [{ userAId: userId }, { userBId: userId }] } }, select: { senderId: true },
        }))?.senderId;
        break;
      case 'USER':
        ownerId = (await this.prisma.user.findFirst({ where: { id, deletedAt: null }, select: { id: true } }))?.id;
        break;
    }
    if (!ownerId) throw new NotFoundException('No se encontró lo que quieres denunciar');
    if (ownerId === userId) throw new BadRequestException('No puedes denunciarte a ti mismo');
    return ownerId;
  }

  /** Idempotente: denunciar dos veces lo mismo devuelve la primera denuncia. */
  async create(userId: string, dto: { targetType: ReportTarget; targetId: string; reason: ReportReason; details?: string }) {
    const targetOwnerId = await this.ownerOf(userId, dto.targetType, dto.targetId);
    const existing = await this.prisma.report.findUnique({
      where: { reporterId_targetType_targetId: { reporterId: userId, targetType: dto.targetType, targetId: dto.targetId } },
    });
    if (existing) return { id: existing.id, status: existing.status };
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const today = await this.prisma.report.count({ where: { reporterId: userId, createdAt: { gte: startOfDay } } });
    if (today >= MAX_REPORTS_PER_DAY) {
      throw new HttpException(`Límite de ${MAX_REPORTS_PER_DAY} denuncias por día`, HttpStatus.TOO_MANY_REQUESTS);
    }
    try {
      const r = await this.prisma.report.create({
        data: {
          reporterId: userId, targetType: dto.targetType, targetId: dto.targetId, targetOwnerId,
          reason: dto.reason, details: dto.details?.trim() || null,
        },
      });
      return { id: r.id, status: r.status };
    } catch (e) {
      // Dos denuncias simultáneas de la misma persona: gana la primera.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const again = await this.prisma.report.findUniqueOrThrow({
          where: { reporterId_targetType_targetId: { reporterId: userId, targetType: dto.targetType, targetId: dto.targetId } },
        });
        return { id: again.id, status: again.status };
      }
      throw e;
    }
  }
}

import { FollowStatus, Prisma, ProcessingStatus } from '@prisma/client';

/**
 * Regla única de visibilidad (también la usará el feed, F07). Un anónimo solo ve contenido público
 * de cuentas públicas; los bloqueos excluyen en ambos sentidos; una cuenta privada solo muestra
 * sus publicaciones, incluso las "públicas", a seguidores aceptados.
 */
export function postVisibleWhere(viewerId?: string): Prisma.PostWhereInput {
  const base: Prisma.PostWhereInput = { deletedAt: null, hiddenAt: null, status: ProcessingStatus.READY, author: { deletedAt: null } };
  if (!viewerId) {
    return { ...base, audience: 'PUBLIC', author: { deletedAt: null, isPrivate: false } };
  }
  const follows = { followers: { some: { followerId: viewerId, status: FollowStatus.ACCEPTED } } };
  return {
    AND: [
      base,
      {
        author: {
          NOT: { OR: [{ blocksMade: { some: { blockedId: viewerId } } }, { blockedBy: { some: { blockerId: viewerId } } }] },
        },
      },
      {
        OR: [
          { authorId: viewerId },
          { audience: 'PUBLIC', author: { OR: [{ isPrivate: false }, follows] } },
          { audience: 'FOLLOWERS', author: follows },
          { audience: 'CLOSE_CIRCLE', author: { closeCircle: { some: { friendId: viewerId } } } },
        ],
      },
    ],
  };
}

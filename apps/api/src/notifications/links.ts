import { NotificationType } from '@prisma/client';

const MODERATION_CODES = new Set(['SANCTION_WARNING', 'CONTENT_REMOVED', 'CONTENT_HIDDEN', 'CONTENT_RESTORED', 'APPEAL_UPHELD', 'APPEAL_OVERTURNED']);

/**
 * Enlace profundo (F10.11) al que lleva un aviso o un push: una ruta de la app, nunca una URL externa ni nada
 * con audio. La app lo abre con sus propias comprobaciones de permiso, así que un enlace a algo que ya no puede
 * ver termina en «no disponible» y no expone contenido privado.
 */
export function linkFor(n: { type: NotificationType | 'MESSAGE'; postId?: string | null; replyId?: string | null; username?: string | null; conversationId?: string | null; code?: string | null }): string {
  switch (n.type) {
    case 'MESSAGE':
      return n.conversationId ? `/chats/${n.conversationId}` : '/chats';
    case 'SECURITY':
      // Lo de moderación lleva al historial, donde se puede apelar.
      return n.code && MODERATION_CODES.has(n.code) ? '/sanctions' : '/notifications';
    case 'FOLLOW':
    case 'FOLLOW_REQUEST':
    case 'FOLLOW_ACCEPTED':
      return n.username ? `/u/${n.username}` : '/notifications';
    case 'REPLY':
    case 'REPLY_LIKE':
      if (n.replyId) return `/replies/${n.replyId}`;
      return n.postId ? `/p/${n.postId}` : '/notifications';
    default:
      return n.postId ? `/p/${n.postId}` : '/notifications';
  }
}

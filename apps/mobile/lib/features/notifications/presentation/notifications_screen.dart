import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/navigation/deep_links.dart';
import '../../playback/data/history_repository.dart' show timeAgo;
import '../domain/notifications.dart';
import 'notifications_providers.dart';

class NotificationsScreen extends ConsumerStatefulWidget {
  const NotificationsScreen({super.key});

  @override
  ConsumerState<NotificationsScreen> createState() =>
      _NotificationsScreenState();
}

class _NotificationsScreenState extends ConsumerState<NotificationsScreen> {
  bool _marked = false;

  IconData _icon(NotificationKind k) => switch (k) {
        NotificationKind.follow => Icons.person_add_alt,
        NotificationKind.followRequest => Icons.person_add_alt_1,
        NotificationKind.followAccepted => Icons.how_to_reg,
        NotificationKind.like => Icons.favorite,
        NotificationKind.reply => Icons.mic,
        NotificationKind.replyLike => Icons.favorite_border,
        NotificationKind.mention => Icons.alternate_email,
        NotificationKind.echo => Icons.repeat,
        NotificationKind.security => Icons.shield_outlined,
        NotificationKind.unknown => Icons.notifications,
      };

  void _open(AppNotification n) {
    if (n.kind == NotificationKind.security) {
      // Las de moderación llevan al historial de sanciones; el resto ya está donde debe (estás en los avisos).
      if (DeepLinks.resolve(n.link) == '/sanctions') context.push('/sanctions');
      return;
    }
    // El servidor manda el enlace; se valida igual que uno que llegue de fuera.
    final link = DeepLinks.resolve(n.link);
    if (link != null) {
      context.push(link);
    } else if (n.opensReply) {
      context.push('/replies/${n.replyId}'); // directo a la respuesta y su hilo
    } else if (n.opensPost) {
      context.push('/p/${n.postId}/replies');
    } else {
      if (n.actorUsername != null) context.push('/u/${n.actorUsername}');
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(notificationsProvider);
    // Primera carga lista: se marcan como leídas (la lista sigue mostrando cuáles eran nuevas).
    if (!_marked && s.hasValue) {
      _marked = true;
      Future.microtask(
          () => ref.read(notificationsProvider.notifier).markAllRead());
    }
    return Scaffold(
      appBar: AppBar(title: const Text('Avisos'), actions: [
        IconButton(
          key: const Key('notif-settings'),
          tooltip: 'Preferencias de avisos',
          icon: const Icon(Icons.tune),
          onPressed: () => context.push('/notifications/settings'),
        ),
      ]),
      body: s.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text('$e', key: const Key('notif-error')),
            TextButton(
                key: const Key('notif-retry'),
                onPressed: () => ref.invalidate(notificationsProvider),
                child: const Text('Reintentar')),
          ]),
        ),
        data: (page) {
          if (page.items.isEmpty) {
            return const Center(
                child: Text('Aún no tienes avisos', key: Key('notif-empty')));
          }
          return RefreshIndicator(
            onRefresh: () async {
              _marked = false;
              ref.invalidate(notificationsProvider);
              await ref.read(notificationsProvider.future);
            },
            child: ListView.builder(
              itemCount: page.items.length + (page.nextCursor != null ? 1 : 0),
              itemBuilder: (context, i) {
                if (i == page.items.length) {
                  return TextButton(
                    key: const Key('notif-more'),
                    onPressed:
                        ref.read(notificationsProvider.notifier).loadMore,
                    child: const Text('Cargar más'),
                  );
                }
                final n = page.items[i];
                return ListTile(
                  key: Key('notif-${n.id}'),
                  leading: CircleAvatar(child: Icon(_icon(n.kind))),
                  title: Text(n.text,
                      style: n.read
                          ? null
                          : const TextStyle(fontWeight: FontWeight.w700)),
                  subtitle: Text(timeAgo(n.createdAt)),
                  trailing: n.read
                      ? null
                      : const Icon(Icons.circle,
                          size: 10, key: Key('unread-dot')),
                  onTap: () => _open(n),
                );
              },
            ),
          );
        },
      ),
    );
  }
}

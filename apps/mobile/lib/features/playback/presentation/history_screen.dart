import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../posts/domain/post.dart';
import '../data/history_repository.dart';
import 'post_player.dart';

/// Lo que ya escuchaste, lo más reciente primero. Se puede volver a oír (salvo los
/// OneListen consumidos, que quedan bloqueados) y la lista funciona como cola.
class HistoryScreen extends ConsumerWidget {
  const HistoryScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final h = ref.watch(historyProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Historial')),
      body: h.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text('$e', key: const Key('history-error')),
            TextButton(
                key: const Key('history-retry'),
                onPressed: () => ref.invalidate(historyProvider),
                child: const Text('Reintentar')),
          ]),
        ),
        data: (items) {
          if (items.isEmpty) {
            return const Center(
                child: Text('Todavía no has escuchado nada',
                    key: Key('history-empty')));
          }
          final queue = [for (final i in items) i.post];
          return RefreshIndicator(
            onRefresh: () async {
              ref.invalidate(historyProvider);
              await ref.read(historyProvider.future);
            },
            child: ListView.builder(
              padding: const EdgeInsets.all(8),
              itemCount: items.length,
              itemBuilder: (context, i) =>
                  _HistoryTile(item: items[i], queue: queue),
            ),
          );
        },
      ),
    );
  }
}

class _HistoryTile extends StatelessWidget {
  const _HistoryTile({required this.item, required this.queue});

  final HistoryItem item;
  final List<Post> queue;

  @override
  Widget build(BuildContext context) {
    final p = item.post;
    final theme = Theme.of(context);
    return Card(
      key: Key('history-${p.id}'),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            InkWell(
              onTap: () => context.push('/u/${p.authorUsername}'),
              child: Text('${p.authorLabel} · @${p.authorUsername}',
                  style: theme.textTheme.labelLarge),
            ),
            const SizedBox(height: 4),
            Text((p.title?.isNotEmpty ?? false) ? p.title! : 'Sin título',
                style: theme.textTheme.titleMedium),
            const SizedBox(height: 4),
            PostPlayer(post: p, queue: queue),
            Text(
              '${item.statusLabel} · ${timeAgo(item.lastPlayedAt)}'
              '${item.plays > 1 ? ' · ${item.plays} veces' : ''}',
              key: Key('history-status-${p.id}'),
              style: theme.textTheme.bodySmall,
            ),
          ],
        ),
      ),
    );
  }
}

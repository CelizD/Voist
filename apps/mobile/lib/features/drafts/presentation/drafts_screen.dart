import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../posts/domain/post.dart';
import '../../posts/presentation/publish_screen.dart';
import '../data/file_draft_store.dart';

class DraftsScreen extends ConsumerWidget {
  const DraftsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final drafts = ref.watch(draftsProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Borradores')),
      body: drafts.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => Center(child: Text('$e')),
        data: (list) {
          if (list.isEmpty) {
            return const Center(
                child: Text('No tienes borradores', key: Key('no-drafts')));
          }
          return ListView(
            children: [
              for (final d in list)
                ListTile(
                  key: Key('draft-${d.id}'),
                  leading: const Icon(Icons.mic),
                  title: Text(d.title.isEmpty ? 'Sin título' : d.title),
                  subtitle: Text(
                    '${formatDuration(d.effectiveDuration)}${d.trim != null ? ' · recortado' : ''}',
                  ),
                  onTap: () =>
                      context.push('/publish', extra: PublishArgs.fromDraft(d)),
                  trailing: IconButton(
                    key: Key('draft-delete-${d.id}'),
                    tooltip: 'Borrar borrador',
                    icon: const Icon(Icons.delete_outline),
                    onPressed: () async {
                      final ok = await showDialog<bool>(
                        context: context,
                        builder: (ctx) => AlertDialog(
                          title: const Text('¿Borrar este borrador?'),
                          content: const Text('Se perderá el audio guardado.'),
                          actions: [
                            TextButton(
                                onPressed: () => Navigator.pop(ctx, false),
                                child: const Text('Cancelar')),
                            TextButton(
                                key: const Key('draft-confirm-delete'),
                                onPressed: () => Navigator.pop(ctx, true),
                                child: const Text('Borrar')),
                          ],
                        ),
                      );
                      if (ok == true) {
                        await ref.read(draftStoreProvider).delete(d.id);
                        ref.invalidate(draftsProvider);
                      }
                    },
                  ),
                ),
            ],
          );
        },
      ),
    );
  }
}

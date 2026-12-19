import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/network/api_client.dart';
import '../../interactions/presentation/replies_screen.dart'
    show VoiceClip, VoiceComposer;
import '../../playback/data/history_repository.dart' show timeAgo;
import '../data/chats_repository_impl.dart';
import '../domain/chats.dart';
import 'chats_providers.dart';
import '../../reports/domain/reports.dart';
import '../../reports/presentation/report_sheet.dart';

const maxMessage = Duration(seconds: 300);

/// Pestaña Chats: conversaciones con la última voz y lo que falta por oír.
class ChatsScreen extends ConsumerWidget {
  const ChatsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(conversationsProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Chats')),
      body: s.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text('$e', key: const Key('chats-error')),
            TextButton(
                key: const Key('chats-retry'),
                onPressed: () => ref.invalidate(conversationsProvider),
                child: const Text('Reintentar')),
          ]),
        ),
        data: (page) {
          if (page.items.isEmpty) {
            return const Center(
              child: Padding(
                padding: EdgeInsets.all(24),
                child: Text(
                    'Aún no tienes conversaciones. Entra al perfil de alguien y toca «Enviar mensaje de voz».',
                    key: Key('chats-empty'),
                    textAlign: TextAlign.center),
              ),
            );
          }
          return RefreshIndicator(
            onRefresh: () async {
              ref.invalidate(conversationsProvider);
              ref.invalidate(chatUnreadProvider);
              await ref.read(conversationsProvider.future);
            },
            child: ListView.builder(
              itemCount: page.items.length + (page.nextCursor != null ? 1 : 0),
              itemBuilder: (context, i) {
                if (i == page.items.length) {
                  return TextButton(
                      key: const Key('chats-more'),
                      onPressed:
                          ref.read(conversationsProvider.notifier).loadMore,
                      child: const Text('Cargar más'));
                }
                final c = page.items[i];
                return ListTile(
                  key: Key('chat-${c.id}'),
                  leading: CircleAvatar(
                      child:
                          Text(c.partner.name.characters.first.toUpperCase())),
                  title: Text(c.partner.name,
                      style: c.unread > 0
                          ? const TextStyle(fontWeight: FontWeight.w700)
                          : null),
                  subtitle: Text(c.preview),
                  trailing: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
                      if (c.lastAt != null) Text(timeAgo(c.lastAt!)),
                      if (c.unread > 0)
                        Badge(
                            label: Text('${c.unread}',
                                key: Key('chat-unread-${c.id}'))),
                    ],
                  ),
                  onTap: () async {
                    await context.push('/chats/${c.id}', extra: c.partner);
                    ref.invalidate(conversationsProvider);
                    ref.invalidate(chatUnreadProvider);
                  },
                );
              },
            ),
          );
        },
      ),
    );
  }
}

/// Conversación: burbujas de voz (las mías a la derecha) y un botón para grabar y enviar.
class ChatScreen extends ConsumerStatefulWidget {
  const ChatScreen({super.key, required this.conversationId, this.partner});

  final String conversationId;
  final ChatPartner? partner;

  @override
  ConsumerState<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends ConsumerState<ChatScreen> {
  bool _marked = false;

  Future<void> _markRead() async {
    try {
      await ref.read(chatsRepositoryProvider).markRead(widget.conversationId);
      ref.invalidate(chatUnreadProvider);
    } catch (_) {}
  }

  Future<void> _compose() async {
    final sent = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (_) => VoiceComposer(
        purpose: 'MESSAGE',
        max: maxMessage,
        hint: 'Toca para grabar tu mensaje (máx. 5 min)',
        submit: (assetId) async {
          await ref
              .read(chatsRepositoryProvider)
              .send(widget.conversationId, assetId);
        },
      ),
    );
    if (sent == true) {
      await ref
          .read(messagesProvider(widget.conversationId).notifier)
          .refresh();
    }
  }

  @override
  Widget build(BuildContext context) {
    final id = widget.conversationId;
    final s = ref.watch(messagesProvider(id));
    if (!_marked && s.hasValue) {
      _marked = true;
      Future.microtask(_markRead);
    }
    return Scaffold(
      appBar: AppBar(title: Text(widget.partner?.name ?? 'Chat')),
      floatingActionButton: FloatingActionButton.extended(
        key: const Key('chat-compose'),
        icon: const Icon(Icons.mic),
        label: const Text('Mensaje de voz'),
        onPressed: _compose,
      ),
      body: s.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text(toApiException(e).message, key: const Key('chat-error')),
            TextButton(
                key: const Key('chat-retry'),
                onPressed: () => ref.invalidate(messagesProvider(id)),
                child: const Text('Reintentar')),
          ]),
        ),
        data: (page) {
          if (page.items.isEmpty) {
            return const Center(
                child: Text('Envía la primera voz', key: Key('chat-empty')));
          }
          return ListView(
            padding: const EdgeInsets.fromLTRB(8, 8, 8, 88),
            children: [
              if (page.nextCursor != null)
                TextButton(
                    key: const Key('chat-older'),
                    onPressed:
                        ref.read(messagesProvider(id).notifier).loadOlder,
                    child: const Text('Mensajes anteriores')),
              for (final m in page.items)
                _Bubble(
                  key: ValueKey(m.id),
                  message: m,
                  onDelete: () async {
                    try {
                      await ref.read(messagesProvider(id).notifier).delete(m);
                    } catch (e) {
                      if (context.mounted) {
                        ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(content: Text(toApiException(e).message)));
                      }
                    }
                  },
                ),
            ],
          );
        },
      ),
    );
  }
}

class _Bubble extends ConsumerWidget {
  const _Bubble({super.key, required this.message, required this.onDelete});

  final ChatMessage message;
  final VoidCallback onDelete;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final m = message;
    final scheme = Theme.of(context).colorScheme;
    return Align(
      alignment: m.mine ? Alignment.centerRight : Alignment.centerLeft,
      child: ConstrainedBox(
        constraints:
            BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.85),
        child: Card(
          color: m.mine ? scheme.primaryContainer : null,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(8, 4, 8, 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                VoiceClip(
                  tag: 'msg:${m.id}',
                  playKey: Key('msg-play-${m.id}'),
                  errorKey: Key('msg-error-${m.id}'),
                  waveform: m.waveform,
                  duration: m.duration,
                  loadUrl: () =>
                      ref.read(chatsRepositoryProvider).playUrl(m.id),
                ),
                Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    Text(timeAgo(m.createdAt),
                        style: Theme.of(context).textTheme.bodySmall),
                    if (!m.mine)
                      ReportButton(
                          key: Key('msg-report-${m.id}'),
                          type: ReportTarget.message,
                          targetId: m.id,
                          size: 18),
                    if (m.mine)
                      IconButton(
                        key: Key('msg-delete-${m.id}'),
                        tooltip: 'Borrar mensaje',
                        visualDensity: VisualDensity.compact,
                        icon: const Icon(Icons.delete_outline, size: 18),
                        onPressed: onDelete,
                      ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

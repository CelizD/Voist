import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../notifications/presentation/notifications_providers.dart';
import '../../playback/data/announcer.dart';
import '../../posts/domain/post.dart';
import '../../profile/presentation/profile_screen.dart' show PostTile;
import '../data/feed_repository.dart';
import 'feed_controller.dart';

/// Inicio: "Siguiendo" y "Para ti".
class HomeScreen extends ConsumerWidget {
  const HomeScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final handsFree = ref.watch(handsFreeProvider);
    final unread = ref.watch(unreadCountProvider).valueOrNull ?? 0;
    return DefaultTabController(
      length: 2,
      child: Scaffold(
        appBar: AppBar(
          title: const Text('voist.'),
          actions: [
            IconButton(
              key: const Key('hands-free-toggle'),
              tooltip: handsFree
                  ? 'Desactivar manos libres'
                  : 'Activar manos libres',
              isSelected: handsFree,
              icon: const Icon(Icons.headset_mic_outlined),
              selectedIcon: const Icon(Icons.headset_mic),
              onPressed: () {
                ref.read(handsFreeProvider.notifier).state = !handsFree;
                ScaffoldMessenger.of(context).showSnackBar(SnackBar(
                    content: Text(handsFree
                        ? 'Manos libres desactivado'
                        : 'Manos libres: seguirá la lista solo y dirá cada audio')));
              },
            ),
            IconButton(
              key: const Key('open-notifications'),
              tooltip: 'Avisos',
              icon: Badge(
                isLabelVisible: unread > 0,
                label: Text(unread > 99 ? '99+' : '$unread',
                    key: const Key('unread-badge')),
                child: const Icon(Icons.notifications_none),
              ),
              onPressed: () async {
                await context.push('/notifications');
                ref.invalidate(unreadCountProvider);
              },
            ),
            IconButton(
              key: const Key('open-history'),
              tooltip: 'Historial',
              icon: const Icon(Icons.history),
              onPressed: () => context.push('/history'),
            ),
          ],
          bottom: const TabBar(
              tabs: [Tab(text: 'Siguiendo'), Tab(text: 'Para ti')]),
        ),
        body: const TabBarView(children: [
          FeedList(
              feed: FeedKey(FeedKind.following),
              emptyText: 'Sigue a personas para escuchar sus audios aquí',
              showExploreButton: true),
          FeedList(
              feed: FeedKey(FeedKind.discover),
              emptyText: 'Aún no hay audios para ti'),
        ]),
      ),
    );
  }
}

/// Explorar: lo descubrible, filtrable por categoría.
class ExploreScreen extends StatefulWidget {
  const ExploreScreen({super.key});

  @override
  State<ExploreScreen> createState() => _ExploreScreenState();
}

class _ExploreScreenState extends State<ExploreScreen> {
  String? _category;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Explorar')),
      body: Column(
        children: [
          SizedBox(
            height: 52,
            child: ListView(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              children: [
                for (final c in [null, ...categories])
                  Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: ChoiceChip(
                      key: Key('cat-${c ?? 'all'}'),
                      label: Text(c ?? 'Todo'),
                      selected: _category == c,
                      onSelected: (_) => setState(() => _category = c),
                    ),
                  ),
              ],
            ),
          ),
          Expanded(
            child: FeedList(
              key: ValueKey(_category),
              feed: FeedKey(FeedKind.discover, _category),
              emptyText: 'No hay audios en esta categoría todavía',
            ),
          ),
        ],
      ),
    );
  }
}

/// Lista infinita con recarga por arrastre, estado vacío y reintento.
class FeedList extends ConsumerWidget {
  const FeedList(
      {super.key,
      required this.feed,
      required this.emptyText,
      this.showExploreButton = false});

  final FeedKey feed;
  final String emptyText;
  final bool showExploreButton;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(feedProvider(feed));
    final ctrl = ref.read(feedProvider(feed).notifier);
    return state.when(
      loading: () => const Center(child: CircularProgressIndicator()),
      error: (e, _) => Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Text('$e', key: const Key('feed-error')),
          TextButton(
              key: const Key('feed-retry'),
              onPressed: ctrl.refresh,
              child: const Text('Reintentar')),
        ]),
      ),
      data: (page) {
        if (page.items.isEmpty) {
          return RefreshIndicator(
            onRefresh: ctrl.refresh,
            child: ListView(children: [
              const SizedBox(height: 120),
              Center(
                  child: Text(emptyText,
                      key: const Key('feed-empty'),
                      textAlign: TextAlign.center)),
              if (showExploreButton)
                Center(
                  child: TextButton(
                    key: const Key('go-explore'),
                    onPressed: () => context.go('/explore'),
                    child: const Text('Explorar'),
                  ),
                ),
            ]),
          );
        }
        return RefreshIndicator(
          onRefresh: ctrl.refresh,
          child: ListView.builder(
            padding: const EdgeInsets.all(8),
            itemCount: page.items.length + (page.nextCursor != null ? 1 : 0),
            itemBuilder: (context, i) {
              if (i == page.items.length) {
                return _LoadMore(
                    key: ValueKey(page.nextCursor), onVisible: ctrl.loadMore);
              }
              final p = page.items[i];
              return PostTile(
                  key: ValueKey(p.id),
                  post: p,
                  showAuthor: true,
                  queue: page.items);
            },
          ),
        );
      },
    );
  }
}

/// Al llegar al final de la lista pide la página siguiente; si falla, ofrece reintentar.
class _LoadMore extends StatefulWidget {
  const _LoadMore({super.key, required this.onVisible});

  final Future<bool> Function() onVisible;

  @override
  State<_LoadMore> createState() => _LoadMoreState();
}

class _LoadMoreState extends State<_LoadMore> {
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _failed = false);
    final ok = await widget.onVisible();
    if (mounted && !ok) setState(() => _failed = true);
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.all(16),
      child: Center(
        child: _failed
            ? TextButton(
                key: const Key('feed-more-retry'),
                onPressed: _load,
                child: const Text('No se pudo cargar. Reintentar'))
            : const CircularProgressIndicator(),
      ),
    );
  }
}

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../posts/domain/post.dart';
import '../data/feed_repository.dart';

/// Identifica un feed: el de seguidos, o "Para ti" (con categoría opcional).
class FeedKey {
  const FeedKey(this.kind, [this.category]);

  final FeedKind kind;
  final String? category;

  @override
  bool operator ==(Object other) =>
      other is FeedKey && other.kind == kind && other.category == category;

  @override
  int get hashCode => Object.hash(kind, category);
}

final feedProvider =
    AsyncNotifierProvider.autoDispose.family<FeedController, PostPage, FeedKey>(
  FeedController.new,
);

/// Feed con paginación por cursor y recarga. Evita repetidos si el servidor reordena entre páginas.
class FeedController extends AutoDisposeFamilyAsyncNotifier<PostPage, FeedKey> {
  bool _loadingMore = false;

  @override
  Future<PostPage> build(FeedKey arg) =>
      ref.watch(feedRepositoryProvider).page(arg.kind, category: arg.category);

  Future<void> refresh() async {
    ref.invalidateSelf();
    await future;
  }

  /// Carga la siguiente página. Un fallo de red no borra lo ya mostrado: devuelve `false` para avisar.
  Future<bool> loadMore() async {
    final current = state.valueOrNull;
    if (current == null || current.nextCursor == null || _loadingMore) {
      return true;
    }
    _loadingMore = true;
    try {
      final next = await ref
          .read(feedRepositoryProvider)
          .page(arg.kind, cursor: current.nextCursor, category: arg.category);
      final seen = current.items.map((p) => p.id).toSet();
      state = AsyncData(PostPage(
          [...current.items, ...next.items.where((p) => !seen.contains(p.id))],
          next.nextCursor));
      return true;
    } catch (_) {
      return false;
    } finally {
      _loadingMore = false;
    }
  }
}

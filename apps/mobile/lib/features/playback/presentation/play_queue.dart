import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../posts/domain/post.dart';

/// Cola de reproducción: la lista desde la que se tocó una publicación (feed, perfil…).
class QueueState {
  const QueueState({this.items = const [], this.index = -1});

  final List<Post> items;
  final int index;

  Post? get current => index >= 0 && index < items.length ? items[index] : null;

  /// Publicaciones que se pueden oír en esa dirección, la más cercana primero.
  /// Se saltan los OneListen que ya se escucharon (siguen bloqueados).
  List<Post> candidates(int direction) {
    if (index < 0) return const [];
    final out = <Post>[];
    for (var i = index + direction;
        i >= 0 && i < items.length;
        i += direction) {
      if (!items[i].locked) out.add(items[i]);
    }
    return out;
  }

  bool get hasNext => candidates(1).isNotEmpty;
  bool get hasPrevious => candidates(-1).isNotEmpty;
}

class PlayQueue extends StateNotifier<QueueState> {
  PlayQueue() : super(const QueueState());

  /// Se toca [post] dentro de [items]: esa lista pasa a ser la cola.
  void set(List<Post> items, Post post) {
    final i = items.indexWhere((p) => p.id == post.id);
    state = i < 0
        ? QueueState(items: [post], index: 0)
        : QueueState(items: List.unmodifiable(items), index: i);
  }

  /// Empezó a sonar [post]: se mueve el puntero dentro de la cola actual (si está en ella).
  void select(Post post) {
    final i = state.items.indexWhere((p) => p.id == post.id);
    if (i >= 0 && i != state.index) {
      state = QueueState(items: state.items, index: i);
    }
  }
}

final playQueueProvider =
    StateNotifierProvider<PlayQueue, QueueState>((ref) => PlayQueue());

import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../data/notifications_repository_impl.dart';
import '../domain/notifications.dart';

/// Cuántos avisos sin leer (insignia de la campana). Se consulta al abrir y cada minuto.
final unreadCountProvider = StreamProvider.autoDispose<int>((ref) async* {
  final repo = ref.watch(notificationsRepositoryProvider);
  var last = 0;
  Future<int> fetch() async {
    try {
      return last = await repo.unreadCount();
    } catch (_) {
      return last; // sin red: se conserva el último valor
    }
  }

  yield await fetch();
  yield* Stream.periodic(const Duration(minutes: 1)).asyncMap((_) => fetch());
});

final notificationsProvider = AsyncNotifierProvider.autoDispose<
    NotificationsController, NotificationPage>(NotificationsController.new);

class NotificationsController
    extends AutoDisposeAsyncNotifier<NotificationPage> {
  @override
  Future<NotificationPage> build() =>
      ref.watch(notificationsRepositoryProvider).page();

  Future<void> loadMore() async {
    final cur = state.valueOrNull;
    if (cur == null || cur.nextCursor == null) return;
    final next = await ref
        .read(notificationsRepositoryProvider)
        .page(cursor: cur.nextCursor);
    final seen = cur.items.map((n) => n.id).toSet();
    state = AsyncData(NotificationPage(
        [...cur.items, ...next.items.where((n) => !seen.contains(n.id))],
        next.nextCursor));
  }

  /// Al abrir la bandeja todo se da por visto; la lista conserva cuáles eran nuevas
  /// hasta que se vuelva a abrir.
  Future<void> markAllRead() async {
    try {
      await ref.read(notificationsRepositoryProvider).markRead();
      ref.invalidate(unreadCountProvider);
    } catch (_) {}
  }
}

import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/config/config.dart';
import '../../../core/providers/providers.dart';
import '../../auth/presentation/auth_controller.dart';
import '../data/chat_realtime.dart';
import '../data/chats_repository_impl.dart';
import '../domain/chats.dart';

/// Mensajes sin oír en total (insignia de la pestaña Chats); se consulta cada minuto.
final chatUnreadProvider = StreamProvider.autoDispose<int>((ref) async* {
  final repo = ref.watch(chatsRepositoryProvider);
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

/// Conversaciones archivadas (F09.12).
final archivedConversationsProvider =
    FutureProvider.autoDispose<ConversationPage>((ref) =>
        ref.watch(chatsRepositoryProvider).conversations(archived: true));

/// Solicitudes de mensaje pendientes de aceptar (primera página).
final chatRequestsProvider = FutureProvider.autoDispose<ConversationPage>(
    (ref) => ref.watch(chatsRepositoryProvider).requests());

final conversationsProvider = AsyncNotifierProvider.autoDispose<
    ConversationsController, ConversationPage>(ConversationsController.new);

class ConversationsController
    extends AutoDisposeAsyncNotifier<ConversationPage> {
  @override
  Future<ConversationPage> build() =>
      ref.watch(chatsRepositoryProvider).conversations();

  Future<void> loadMore() async {
    final cur = state.valueOrNull;
    if (cur == null || cur.nextCursor == null) return;
    final next = await ref
        .read(chatsRepositoryProvider)
        .conversations(cursor: cur.nextCursor);
    final seen = cur.items.map((c) => c.id).toSet();
    state = AsyncData(ConversationPage(
        [...cur.items, ...next.items.where((c) => !seen.contains(c.id))],
        next.nextCursor));
  }
}

/// Mensajes de una conversación (cronológicos). Se refresca solo mientras la pantalla está abierta.
final messagesProvider = AsyncNotifierProvider.autoDispose
    .family<MessagesController, MessagePage, String>(MessagesController.new);

class MessagesController
    extends AutoDisposeFamilyAsyncNotifier<MessagePage, String> {
  Timer? _poll;

  @override
  Future<MessagePage> build(String arg) {
    ref.onDispose(() => _poll?.cancel());
    _poll = Timer.periodic(const Duration(seconds: 15), (_) => refresh());
    return ref.watch(chatsRepositoryProvider).messages(arg);
  }

  /// Trae lo último y conserva lo que ya se había cargado hacia atrás.
  Future<void> refresh() async {
    final cur = state.valueOrNull;
    if (cur == null) return;
    try {
      final fresh = await ref.read(chatsRepositoryProvider).messages(arg);
      final seen = fresh.items.map((m) => m.id).toSet();
      final older = cur.items
          .where((m) =>
              !seen.contains(m.id) &&
              m.createdAt.isBefore(fresh.items.isEmpty
                  ? DateTime.now()
                  : fresh.items.first.createdAt))
          .toList();
      state = AsyncData(MessagePage([...older, ...fresh.items],
          older.isEmpty ? fresh.nextCursor : cur.nextCursor));
    } catch (_) {
      // sin red: se queda lo que había
    }
  }

  Future<void> loadOlder() async {
    final cur = state.valueOrNull;
    if (cur == null || cur.nextCursor == null) return;
    final older = await ref
        .read(chatsRepositoryProvider)
        .messages(arg, cursor: cur.nextCursor);
    state = AsyncData(
        MessagePage([...older.items, ...cur.items], older.nextCursor));
  }

  Future<void> delete(ChatMessage m) async {
    await ref.read(chatsRepositoryProvider).delete(m.id);
    final cur = state.valueOrNull;
    if (cur != null) {
      state = AsyncData(MessagePage(
          cur.items.where((x) => x.id != m.id).toList(), cur.nextCursor));
    }
  }
}

/// Conexión en vivo del chat: solo existe con sesión iniciada. Si se cae, la app sigue con el sondeo.
final chatRealtimeProvider = Provider<ChatRealtime>((ref) {
  final user = ref.watch(authControllerProvider).valueOrNull;
  if (user == null) return NoChatRealtime();
  final rt = WsChatRealtime(
    baseUrl: apiBaseUrl,
    readToken: () async =>
        (await ref.read(tokenStorageProvider).read())?.access,
    // Una llamada autenticada renueva el token caducado (el interceptor de Dio lo hace solo).
    refreshSession: () async {
      await ref.read(dioProvider).get<dynamic>('/conversations/unread-count');
    },
  );
  ref.onDispose(rt.dispose);
  return rt;
});

/// Quién está grabando ahora, por conversación (se apaga solo a los 6 s sin señal).
final partnerRecordingProvider =
    StateProvider.autoDispose.family<bool, String>((ref, id) => false);

/// Traduce los eventos en vivo a refrescos de lo que esté en pantalla. Se observa desde el shell.
final chatRealtimeBinderProvider = Provider<void>((ref) {
  final timers = <String, Timer>{};
  final sub = ref.watch(chatRealtimeProvider).events.listen((e) {
    if (e.changesData) {
      ref.invalidate(chatUnreadProvider);
      ref.invalidate(conversationsProvider);
      ref.invalidate(chatRequestsProvider);
      final id = e.conversationId;
      if (id != null) {
        // refresh() conserva lo ya cargado; no se recrea el controlador.
        ref.read(messagesProvider(id).notifier).refresh();
      }
    } else if (e.type == 'recording' && e.conversationId != null) {
      final id = e.conversationId!;
      timers.remove(id)?.cancel();
      ref.read(partnerRecordingProvider(id).notifier).state = e.on;
      if (e.on) {
        timers[id] = Timer(const Duration(seconds: 6), () {
          ref.read(partnerRecordingProvider(id).notifier).state = false;
        });
      }
    }
  });
  ref.onDispose(() {
    sub.cancel();
    for (final t in timers.values) {
      t.cancel();
    }
  });
});

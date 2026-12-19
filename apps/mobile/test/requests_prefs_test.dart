import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:voist/core/network/api_client.dart';
import 'package:voist/features/chats/data/chats_repository_impl.dart';
import 'package:voist/features/chats/domain/chats.dart';
import 'package:voist/features/chats/presentation/chats_screens.dart';
import 'package:voist/features/notifications/data/notifications_repository_impl.dart';
import 'package:voist/features/notifications/domain/notifications.dart';
import 'package:voist/features/notifications/presentation/notification_settings_screen.dart';
import 'package:voist/features/recorder/data/recorder_service.dart';

import 'chats_test.dart' show FakeChats, conv, msg;
import 'notifications_test.dart' show FakeNotifications;
import 'support/fake_adapter.dart';
import 'support/fakes.dart' show FakeRecorder;

Dio dio(FakeAdapter a) =>
    Dio(BaseOptions(baseUrl: 'http://api.test/v1'))..httpClientAdapter = a;

void main() {
  group('modelo y repositorios', () {
    test('el estado de la conversación se lee; sin dato es normal', () {
      expect(ConversationSummary.fromJson(conv('c', 'bob')).state, 'ACTIVE');
      expect(
          ConversationSummary.fromJson(
              {...conv('c', 'bob'), 'state': 'REQUEST_SENT'}).state,
          'REQUEST_SENT');
      expect(
          MessagePage.fromJson({
            'items': [msg('a')],
            'nextCursor': null,
            'state': 'REQUEST_RECEIVED'
          }).state,
          'REQUEST_RECEIVED');
      expect(MessagePage.fromJson({'items': [], 'nextCursor': null}).state,
          'ACTIVE');
    });

    test('la insignia suma lo no oído y las solicitudes', () async {
      final a = FakeAdapter((o, b) => jsonBody({'count': 2, 'requests': 3}));
      expect(await ChatsRepositoryImpl(dio(a)).unreadCount(), 5);
      final old = FakeAdapter((o, b) => jsonBody({'count': 2}));
      expect(await ChatsRepositoryImpl(dio(old)).unreadCount(), 2);
    });

    test('aceptar y rechazar llaman a su ruta', () async {
      final a = FakeAdapter((o, b) => jsonBody({'state': 'ACTIVE'}));
      final repo = ChatsRepositoryImpl(dio(a));
      await repo.accept('c1');
      await repo.decline('c2');
      expect(a.count('POST', '/conversations/c1/accept'), 1);
      expect(a.count('POST', '/conversations/c2/decline'), 1);
    });

    test('guardar preferencias manda todo y el desfase horario', () async {
      final a = FakeAdapter((o, b) => jsonBody({
            'follows': true,
            'likes': false,
            'quietStart': 1320,
            'quietEnd': 420,
          }));
      final saved = await NotificationsRepositoryImpl(dio(a)).savePreferences(
          const NotificationPrefs(
              likes: false, quietStart: 1320, quietEnd: 420),
          utcOffsetMin: 60);
      final body = bodyJson(a.bodies.single);
      expect(body['likes'], false);
      expect(body['quietStart'], 1320);
      expect(body['utcOffsetMin'], 60);
      expect(saved.likes, isFalse);
      expect(saved.hasQuietHours, isTrue);
    });

    test('preferencias por defecto y horas legibles', () {
      final p = NotificationPrefs.fromJson({});
      expect([p.follows, p.likes, p.replies, p.mentions, p.messages, p.push],
          everyElement(isTrue));
      expect(p.hasQuietHours, isFalse);
      expect(formatMinutes(1320), '22:00');
      expect(formatMinutes(425), '07:05');
    });
  });

  group('solicitudes de mensaje', () {
    Future<void> pumpRequests(WidgetTester t, FakeChats repo) async {
      final router = GoRouter(routes: [
        GoRoute(path: '/', builder: (_, __) => const ChatRequestsScreen()),
        GoRoute(
            path: '/chats/:id',
            builder: (_, s) => Text('chat ${s.pathParameters['id']}',
                key: const Key('opened'))),
      ]);
      await t.pumpWidget(ProviderScope(
        overrides: [chatsRepositoryProvider.overrideWithValue(repo)],
        child: MaterialApp.router(routerConfig: router),
      ));
      await t.pumpAndSettle();
    }

    testWidgets('sin solicitudes lo dice', (t) async {
      await pumpRequests(t, FakeChats());
      expect(find.byKey(const Key('requests-empty')), findsOneWidget);
    });

    testWidgets('lista quién escribe y abre la conversación', (t) async {
      await pumpRequests(
          t,
          FakeChats()
            ..requestItems = [
              {
                ...conv('c7', 'zoe', mine: false, name: 'Zoe M.'),
                'state': 'REQUEST_RECEIVED'
              }
            ]);
      expect(find.text('Zoe M.'), findsOneWidget);
      await t.tap(find.byKey(const Key('request-c7')));
      await t.pumpAndSettle();
      expect(find.text('chat c7'), findsOneWidget);
    });

    testWidgets('la pestaña Chats avisa de las solicitudes pendientes',
        (t) async {
      final router = GoRouter(routes: [
        GoRoute(path: '/', builder: (_, __) => const ChatsScreen()),
        GoRoute(
            path: '/chats/requests',
            builder: (_, __) => const Text('bandeja', key: Key('opened'))),
      ]);
      final repo = FakeChats()
        ..convs = [conv('c1', 'bob', mine: false)]
        ..requestItems = [conv('c7', 'zoe', mine: false)];
      await t.pumpWidget(ProviderScope(
        overrides: [chatsRepositoryProvider.overrideWithValue(repo)],
        child: MaterialApp.router(routerConfig: router),
      ));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('chat-requests')), findsOneWidget);
      expect(find.byKey(const Key('chat-c1')), findsOneWidget);
      await t.tap(find.byKey(const Key('chat-requests')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('opened')), findsOneWidget);
    });

    testWidgets('sin solicitudes no hay entrada extra', (t) async {
      final repo = FakeChats()..convs = [conv('c1', 'bob', mine: false)];
      await t.pumpWidget(ProviderScope(
        overrides: [chatsRepositoryProvider.overrideWithValue(repo)],
        child: const MaterialApp(home: ChatsScreen()),
      ));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('chat-requests')), findsNothing);
    });

    Future<void> pumpChat(WidgetTester t, FakeChats repo) async {
      await t.pumpWidget(ProviderScope(
        overrides: [
          chatsRepositoryProvider.overrideWithValue(repo),
          recorderServiceProvider.overrideWithValue(FakeRecorder()),
        ],
        child: const MaterialApp(
            home: ChatScreen(
                conversationId: 'c1',
                partner: ChatPartner(id: 'u', username: 'bob'))),
      ));
      await t.pumpAndSettle();
      addTearDown(() async => t.pumpWidget(const SizedBox()));
    }

    testWidgets('al abrir una solicitud recibida se puede aceptar', (t) async {
      final r = FakeChats()
        ..state = 'REQUEST_RECEIVED'
        ..messagesNewestFirst = [msg('m1')];
      await pumpChat(t, r);
      expect(find.byKey(const Key('chat-request-banner')), findsOneWidget);
      await t.tap(find.byKey(const Key('chat-accept')));
      await t.pumpAndSettle();
      expect(r.calls, contains('accept:c1'));
      expect(find.byKey(const Key('chat-request-banner')), findsNothing);
    });

    testWidgets('y rechazar', (t) async {
      final r = FakeChats()
        ..state = 'REQUEST_RECEIVED'
        ..messagesNewestFirst = [msg('m1')];
      await pumpChat(t, r);
      await t.tap(find.byKey(const Key('chat-decline')));
      await t.pumpAndSettle();
      expect(r.calls, contains('decline:c1'));
    });

    testWidgets('quien escribió ve que está pendiente', (t) async {
      final r = FakeChats()
        ..state = 'REQUEST_SENT'
        ..messagesNewestFirst = [msg('m1', mine: true)];
      await pumpChat(t, r);
      expect(find.byKey(const Key('chat-request-sent')), findsOneWidget);
      expect(find.byKey(const Key('chat-request-banner')), findsNothing);
    });

    testWidgets('un chat normal no muestra avisos', (t) async {
      final r = FakeChats()..messagesNewestFirst = [msg('m1')];
      await pumpChat(t, r);
      expect(find.byKey(const Key('chat-request-banner')), findsNothing);
      expect(find.byKey(const Key('chat-request-sent')), findsNothing);
    });
  });

  group('preferencias de avisos', () {
    Future<FakeNotifications> pump(WidgetTester t, FakeNotifications n) async {
      await t.pumpWidget(ProviderScope(
        overrides: [notificationsRepositoryProvider.overrideWithValue(n)],
        child: const MaterialApp(home: NotificationSettingsScreen()),
      ));
      await t.pumpAndSettle();
      return n;
    }

    testWidgets('muestra lo guardado y guarda cada cambio', (t) async {
      final n = await pump(
          t,
          FakeNotifications()
            ..prefs = const NotificationPrefs(mentions: false));
      expect(
          t.widget<SwitchListTile>(find.byKey(const Key('pref-likes'))).value,
          isTrue);
      expect(
          t
              .widget<SwitchListTile>(find.byKey(const Key('pref-mentions')))
              .value,
          isFalse);
      await t.tap(find.byKey(const Key('pref-likes')));
      await t.pumpAndSettle();
      expect(n.savedPrefs.single.likes, isFalse);
      expect(n.savedPrefs.single.mentions, isFalse); // lo demás se conserva
      expect(n.lastOffset, DateTime.now().timeZoneOffset.inMinutes);
      expect(
          t.widget<SwitchListTile>(find.byKey(const Key('pref-likes'))).value,
          isFalse);
    });

    testWidgets(
        'el horario de silencio se activa con un horario razonable y se quita',
        (t) async {
      final n = await pump(t, FakeNotifications());
      expect(find.byKey(const Key('quiet-start')), findsNothing);
      await t.tap(find.byKey(const Key('pref-quiet')));
      await t.pumpAndSettle();
      expect(n.savedPrefs.last.quietStart, 1320);
      expect(n.savedPrefs.last.quietEnd, 420);
      expect(find.text('Desde 22:00'), findsOneWidget);
      expect(find.text('Hasta 07:00'), findsOneWidget);
      await t.tap(find.byKey(const Key('pref-quiet')));
      await t.pumpAndSettle();
      expect(n.savedPrefs.last.hasQuietHours, isFalse);
      expect(find.byKey(const Key('quiet-start')), findsNothing);
    });

    testWidgets('si el servidor falla, el interruptor vuelve atrás y avisa',
        (t) async {
      final n = await pump(t, FakeNotifications());
      n.prefsError = const ApiException('Sin conexión');
      await t.tap(find.byKey(const Key('pref-push')));
      await t.pumpAndSettle();
      expect(t.widget<SwitchListTile>(find.byKey(const Key('pref-push'))).value,
          isTrue);
      expect(find.text('Sin conexión'), findsOneWidget);
    });

    testWidgets('si no carga, error con reintento', (t) async {
      final n = await pump(
          t, FakeNotifications()..prefsError = const ApiException('sin red'));
      expect(find.byKey(const Key('prefs-error')), findsOneWidget);
      n.prefsError = null;
      await t.tap(find.byKey(const Key('prefs-retry')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('pref-likes')), findsOneWidget);
    });
  });
}

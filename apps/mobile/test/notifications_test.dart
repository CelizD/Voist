import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:voist/app/app.dart';
import 'package:voist/app/router.dart';
import 'package:voist/core/navigation/deep_links.dart';
import 'package:voist/features/auth/data/auth_repository_impl.dart';
import 'package:voist/features/auth/presentation/auth_controller.dart';
import 'package:voist/features/feed/data/feed_repository.dart';
import 'package:voist/features/interactions/data/interactions_repository_impl.dart';
import 'package:voist/features/notifications/data/notifications_repository_impl.dart';
import 'package:voist/features/interactions/presentation/replies_screen.dart';
import 'package:voist/features/notifications/data/push_registration.dart';
import 'package:voist/features/notifications/domain/notifications.dart';
import 'package:voist/features/posts/data/posts_repository_impl.dart';
import 'package:voist/features/profile/data/profile_repository_impl.dart';

import 'interactions_test.dart' show FakeInteractions;
import 'support/fakes.dart';

Map<String, dynamic> notif(String id, String type,
        {bool read = false, String? title, String? name, String? postId}) =>
    {
      'id': id,
      'type': type,
      'actor': {'id': 'a', 'username': 'bob', 'displayName': name},
      'postId': postId,
      'postTitle': title,
      'replyId': null,
      'createdAt': DateTime.now().toUtc().toIso8601String(),
      'read': read,
    };

class FakeNotifications implements NotificationsRepository {
  List<Map<String, dynamic>> items = [];
  int unread = 0;
  int markReads = 0;
  final List<String> registered = [];
  final List<String> removed = [];
  Object? error;

  @override
  Future<NotificationPage> page({String? cursor}) async {
    if (error != null) throw error!;
    return NotificationPage(
        [for (final i in items) AppNotification.fromJson(i)], null);
  }

  NotificationPrefs prefs = const NotificationPrefs();
  Object? prefsError;
  final List<NotificationPrefs> savedPrefs = [];
  int? lastOffset;

  @override
  Future<NotificationPrefs> preferences() async {
    if (prefsError != null) throw prefsError!;
    return prefs;
  }

  @override
  Future<NotificationPrefs> savePreferences(NotificationPrefs p,
      {required int utcOffsetMin}) async {
    if (prefsError != null) throw prefsError!;
    savedPrefs.add(p);
    lastOffset = utcOffsetMin;
    return prefs = p;
  }

  @override
  Future<int> unreadCount() async => unread;

  @override
  Future<void> markRead({List<String>? ids}) async {
    markReads++;
    unread = 0;
  }

  @override
  Future<void> registerDevice(String token, String platform) async =>
      registered.add('$token:$platform');

  @override
  Future<void> removeDevice(String token) async => removed.add(token);
}

class FakePushSource implements PushTokenSource {
  FakePushSource(this.value);
  String? value;
  final controller = StreamController<String>.broadcast();

  @override
  Future<String?> token() async => value;

  @override
  Stream<String> get refreshed => controller.stream;
}

class FakeOpenSource implements PushOpenSource {
  FakeOpenSource({this.first});
  String? first;
  final controller = StreamController<String>.broadcast();

  @override
  Future<String?> initial() async => first;

  @override
  Stream<String> get opened => controller.stream;
}

Future<ProviderContainer> pump(WidgetTester t, FakeNotifications n,
    {FakeAuthRepository? auth,
    FakePushSource? push,
    FakeOpenSource? open,
    FakePostsRepository? posts}) async {
  final c = ProviderContainer(overrides: [
    authRepositoryProvider
        .overrideWithValue(auth ?? FakeAuthRepository(restored: ana)),
    notificationsRepositoryProvider.overrideWithValue(n),
    pushTokenSourceProvider.overrideWithValue(push ?? FakePushSource(null)),
    pushOpenSourceProvider.overrideWithValue(open ?? FakeOpenSource()),
    pushPlatformProvider.overrideWithValue('ANDROID'),
    profileRepositoryProvider
        .overrideWithValue(FakeProfileRepository(profileJson(username: 'bob'))),
    postsRepositoryProvider.overrideWithValue(posts ?? FakePostsRepository()),
    feedRepositoryProvider.overrideWithValue(FakeFeedRepository()),
    interactionsRepositoryProvider.overrideWithValue(FakeInteractions()),
  ]);
  addTearDown(c.dispose);
  await t.pumpWidget(
      UncontrolledProviderScope(container: c, child: const VoistApp()));
  await t.pumpAndSettle();
  return c;
}

void main() {
  group('AppNotification', () {
    test('frases según el tipo', () {
      String s(String type, {String? title}) => AppNotification.fromJson(
              notif('1', type, name: 'Bob Rivera', title: title))
          .text;
      expect(s('FOLLOW'), 'Bob Rivera empezó a seguirte');
      expect(s('FOLLOW_REQUEST'), 'Bob Rivera quiere seguirte');
      expect(s('FOLLOW_ACCEPTED'), 'Bob Rivera aceptó tu solicitud');
      expect(s('LIKE', title: 'Hola'), 'A Bob Rivera le gustó «Hola»');
      expect(s('REPLY'), 'Bob Rivera respondió a tu audio');
      expect(s('REPLY_LIKE'), 'A Bob Rivera le gustó tu respuesta');
    });

    test('sin nombre usa el usuario y un tipo desconocido no rompe', () {
      final n = AppNotification.fromJson(notif('1', 'NUEVO'));
      expect(n.kind, NotificationKind.unknown);
      expect(n.text, 'bob tiene novedades');
    });

    test('solo me gusta y respuestas con publicación abren la publicación', () {
      expect(
          AppNotification.fromJson(notif('1', 'LIKE', postId: 'p')).opensPost,
          isTrue);
      expect(AppNotification.fromJson(notif('1', 'LIKE')).opensPost, isFalse);
      expect(
          AppNotification.fromJson(notif('1', 'FOLLOW', postId: 'p')).opensPost,
          isFalse);
    });
  });

  group('bandeja', () {
    testWidgets(
        'la campana muestra la insignia y la bandeja lista y marca leído',
        (t) async {
      final n = FakeNotifications()
        ..unread = 2
        ..items = [
          notif('1', 'FOLLOW', name: 'Bob'),
          notif('2', 'LIKE', title: 'Mi historia', name: 'Eva'),
        ];
      await pump(t, n);
      expect(find.byKey(const Key('unread-badge')), findsOneWidget);
      expect(find.text('2'), findsOneWidget);

      await t.tap(find.byKey(const Key('open-notifications')));
      await t.pumpAndSettle();
      expect(find.text('Bob empezó a seguirte'), findsOneWidget);
      expect(find.text('A Eva le gustó «Mi historia»'), findsOneWidget);
      expect(find.byKey(const Key('unread-dot')), findsNWidgets(2));
      expect(n.markReads, 1);

      await t.pageBack();
      await t.pumpAndSettle();
      expect(find.byKey(const Key('unread-badge')), findsNothing);
    });

    testWidgets('sin avisos y con error', (t) async {
      final n = FakeNotifications();
      await pump(t, n);
      await t.tap(find.byKey(const Key('open-notifications')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('notif-empty')), findsOneWidget);
      expect(n.markReads, 1);

      n.error = StateError('sin red');
      await t.pageBack();
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('open-notifications')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('notif-error')), findsOneWidget);
      n.error = null;
      n.items = [notif('1', 'FOLLOW')];
      await t.tap(find.byKey(const Key('notif-retry')));
      await t.pumpAndSettle();
      expect(find.text('bob empezó a seguirte'), findsOneWidget);
    });

    testWidgets('un aviso de seguidor abre el perfil', (t) async {
      final n = FakeNotifications()
        ..items = [notif('1', 'FOLLOW', name: 'Bob')];
      await pump(t, n);
      await t.tap(find.byKey(const Key('open-notifications')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('notif-1')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('notif-1')), findsNothing);
      expect(find.byType(AppBar), findsWidgets);
    });

    test(
        'respuestas y me gusta en respuestas abren la respuesta; el me gusta de la publicación, no',
        () {
      AppNotification n(String type, {String? replyId}) =>
          AppNotification.fromJson({
            ...notif('1', type, postId: 'p'),
            'replyId': replyId,
          });
      expect(n('REPLY', replyId: 'r').opensReply, isTrue);
      expect(n('REPLY_LIKE', replyId: 'r').opensReply, isTrue);
      expect(n('REPLY').opensReply, isFalse);
      expect(n('LIKE', replyId: 'r').opensReply, isFalse);
    });

    testWidgets('un aviso de me gusta carga la publicación por id', (t) async {
      final posts = FakePostsRepository();
      final n = FakeNotifications()
        ..items = [
          notif('1', 'LIKE', postId: 'p9', title: 'Hola', name: 'Bob')
        ];
      await pump(t, n, posts: posts);
      await t.tap(find.byKey(const Key('open-notifications')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('notif-1')));
      await t.pumpAndSettle();
      expect(posts.gets, ['p9']);
      expect(find.byType(RepliesScreen), findsOneWidget);
    });

    testWidgets('si la publicación ya no existe lo dice', (t) async {
      final posts = FakePostsRepository()..getError = StateError('x');
      final n = FakeNotifications()..items = [notif('1', 'LIKE', postId: 'p9')];
      await pump(t, n, posts: posts);
      await t.tap(find.byKey(const Key('open-notifications')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('notif-1')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('post-error')), findsOneWidget);
    });
  });

  group('DeepLinks (F10.11)', () {
    const id = '0b1f6e0a-3a5c-4e7d-9a41-5d2c8e9f1a22';
    test('acepta solo rutas conocidas con ids bien formados', () {
      expect(DeepLinks.resolve('/p/$id'), '/p/$id/replies');
      expect(DeepLinks.resolve('/p/$id/replies'), '/p/$id/replies');
      expect(DeepLinks.resolve('https://voist.app/p/$id'), '/p/$id/replies');
      expect(DeepLinks.resolve('voist://p/$id'), '/p/$id/replies');
      expect(DeepLinks.resolve('/replies/$id'), '/replies/$id');
      expect(DeepLinks.resolve('/u/bob_1'), '/u/bob_1');
      expect(DeepLinks.resolve('/chats/$id'), '/chats/$id');
      expect(DeepLinks.resolve('/chats'), '/chats');
      expect(DeepLinks.resolve('/notifications'), '/notifications');
    });

    test('rechaza dominios ajenos, rutas desconocidas y ids manipulados', () {
      for (final bad in [
        null,
        '',
        'https://evil.example/p/$id',
        'https://voist.app.evil.example/p/$id',
        'javascript:alert(1)',
        '//evil.example/p/$id',
        'p/$id',
        '/p/no-es-un-id',
        '/p/$id/admin',
        '/p/$id/replies/extra',
        '/admin',
        '/u/con espacios',
        '/u/../admin',
        '/' * 400,
      ]) {
        expect(DeepLinks.resolve(bad), isNull, reason: '$bad');
      }
    });
  });

  group('avisos agrupados y de seguridad', () {
    test('frases del grupo y de la alerta; la alerta no tiene actor', () {
      final g = AppNotification.fromJson(
          {...notif('1', 'LIKE', name: 'Bob', title: 'Hola'), 'count': 3});
      expect(g.text, 'A Bob y 2 más les gustó «Hola»');
      expect(
          AppNotification.fromJson(
              {...notif('2', 'FOLLOW', name: 'Bob'), 'count': 2}).text,
          'Bob y 1 más empezaron a seguirte');
      final sec = AppNotification.fromJson({
        'id': '3',
        'type': 'SECURITY',
        'code': 'NEW_LOGIN',
        'actor': null,
        'createdAt': DateTime.now().toUtc().toIso8601String(),
        'read': false,
      });
      expect(sec.kind, NotificationKind.security);
      expect(sec.text, contains('dispositivo nuevo'));
      expect(
          AppNotification.fromJson({...notif('4', 'LIKE'), 'actor': null})
              .actor,
          'Alguien');
    });

    testWidgets('la bandeja muestra el grupo, y tocar una alerta no navega',
        (t) async {
      final n = FakeNotifications()
        ..items = [
          {...notif('1', 'LIKE', name: 'Bob', title: 'Hola'), 'count': 3},
          {
            'id': '2',
            'type': 'SECURITY',
            'code': 'PASSWORD_RESET',
            'actor': null,
            'createdAt': DateTime.now().toUtc().toIso8601String(),
            'read': false,
            'link': '/notifications',
          },
        ];
      await pump(t, n);
      await t.tap(find.byKey(const Key('open-notifications')));
      await t.pumpAndSettle();
      expect(find.text('A Bob y 2 más les gustó «Hola»'), findsOneWidget);
      expect(
          find.text('Se cambió la contraseña de tu cuenta.'), findsOneWidget);
      await t.tap(find.byKey(const Key('notif-2')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('notif-2')), findsOneWidget); // sigue ahí
    });

    testWidgets('el enlace del servidor decide a dónde lleva el aviso',
        (t) async {
      const id = '0b1f6e0a-3a5c-4e7d-9a41-5d2c8e9f1a22';
      final posts = FakePostsRepository();
      final n = FakeNotifications()
        ..items = [
          {...notif('1', 'LIKE', name: 'Bob'), 'link': '/p/$id'},
        ];
      await pump(t, n, posts: posts);
      await t.tap(find.byKey(const Key('open-notifications')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('notif-1')));
      await t.pumpAndSettle();
      expect(posts.gets, contains(id));
    });
  });

  group('abrir desde una notificación push', () {
    const id = '0b1f6e0a-3a5c-4e7d-9a41-5d2c8e9f1a22';
    String where(ProviderContainer c) => c
        .read(routerProvider)
        .routerDelegate
        .currentConfiguration
        .last
        .matchedLocation;

    testWidgets('un enlace válido abre la pantalla; uno raro se ignora',
        (t) async {
      final open = FakeOpenSource();
      final c = await pump(t, FakeNotifications(), open: open);
      open.controller.add('https://evil.example/p/$id');
      open.controller.add('/admin');
      await t.pumpAndSettle();
      expect(where(c), '/home');
      open.controller.add('/u/bob');
      await t.pumpAndSettle();
      expect(where(c), '/u/bob');
    });

    testWidgets('la que abrió la app desde cerrada también se sigue',
        (t) async {
      final c = await pump(t, FakeNotifications(),
          open: FakeOpenSource(first: '/u/bob'));
      expect(where(c), '/u/bob');
    });

    testWidgets('sin sesión no se abre nada', (t) async {
      final open = FakeOpenSource();
      final c = await pump(t, FakeNotifications(),
          auth: FakeAuthRepository(), open: open);
      open.controller.add('/u/bob');
      await t.pumpAndSettle();
      expect(where(c), '/login');
    });
  });

  group('token push', () {
    testWidgets('se registra al iniciar sesión y se renueva', (t) async {
      final n = FakeNotifications();
      final push = FakePushSource('tok-1');
      await pump(t, n, push: push);
      expect(n.registered, ['tok-1:ANDROID']);
      push.controller.add('tok-2');
      await t.pumpAndSettle();
      expect(n.registered, ['tok-1:ANDROID', 'tok-2:ANDROID']);
    });

    testWidgets('sin token (Firebase sin configurar) no se registra nada',
        (t) async {
      final n = FakeNotifications();
      await pump(t, n);
      expect(n.registered, isEmpty);
    });

    testWidgets('al cerrar sesión se borra el dispositivo', (t) async {
      final n = FakeNotifications();
      final c = await pump(t, n, push: FakePushSource('tok-1'));
      await c.read(authControllerProvider.notifier).logout();
      await t.pumpAndSettle();
      expect(n.removed, ['tok-1']);
    });
  });
}

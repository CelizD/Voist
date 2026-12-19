import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:voist/features/notifications/domain/notifications.dart';
import 'package:voist/features/playback/data/audio_engine.dart';
import 'package:voist/features/posts/data/posts_repository_impl.dart';
import 'package:voist/features/posts/data/upload_service.dart';
import 'package:voist/features/posts/domain/post.dart';
import 'package:voist/features/profile/presentation/profile_screen.dart';
import 'package:voist/features/recorder/data/recorder_service.dart';

import 'chats_test.dart' show StubUpload;
import 'player_test.dart' show FakeEngine;
import 'support/fakes.dart';

Post post(Map<String, dynamic> extra) =>
    Post.fromJson({...postJson(), ...extra});

void main() {
  test('el modelo lee echoes y la tarjeta del original', () {
    final p = post({
      'counts': {'plays': 0, 'likes': 0, 'replies': 0, 'echoes': 3},
      'echoOf': {
        'id': 'o1',
        'title': 'Original',
        'listenMode': 'ONE_LISTEN',
        'durationMs': 5000,
        'author': {'id': 'x', 'username': 'ana', 'displayName': null},
      },
    });
    expect(p.echoes, 3);
    expect(p.echoOf!.title, 'Original');
    expect(p.echoOf!.oneListen, isTrue);
    expect(p.echoOf!.unavailable, isFalse);
    final gone = post({
      'echoOf': {'id': 'o1', 'unavailable': true}
    });
    expect(gone.echoOf!.unavailable, isTrue);
    expect(post({}).echoOf, isNull);
  });

  test('el aviso ECHO se entiende', () {
    final n = AppNotification.fromJson({
      'id': 'n1',
      'type': 'ECHO',
      'actor': {'username': 'bob', 'displayName': null},
      'postId': 'e1',
      'postTitle': 'Mi historia',
      'createdAt': '2026-01-01T00:00:00Z',
    });
    expect(n.kind, NotificationKind.echo);
    expect(n.text, 'bob compartió «Mi historia» con una reflexión');
    expect(n.opensPost, isTrue);
  });

  group('EchoButton', () {
    late FakePostsRepository repo;
    late StubUpload upload;

    Future<void> pump(WidgetTester t, Post p) async {
      repo = FakePostsRepository();
      upload = StubUpload();
      t.view.physicalSize = const Size(800, 1800);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      await t.pumpWidget(ProviderScope(
        overrides: [
          postsRepositoryProvider.overrideWithValue(repo),
          recorderServiceProvider.overrideWithValue(FakeRecorder()),
          recordingPathProvider.overrideWithValue(() async => '/tmp/e.m4a'),
          uploadServiceProvider.overrideWithValue(upload),
          audioEngineFactoryProvider.overrideWithValue(() => FakeEngine()),
        ],
        child: MaterialApp(home: Scaffold(body: PostTile(post: p))),
      ));
      await t.pumpAndSettle();
    }

    testWidgets('graba la reflexión, la sube como POST y suma al contador',
        (t) async {
      await pump(
          t,
          post({
            'counts': {'plays': 0, 'likes': 0, 'replies': 0, 'echoes': 2}
          }));
      expect(find.text('2'), findsOneWidget);
      await t.tap(find.byKey(const Key('echo-p1')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('reply-record')));
      await t.pump();
      await t.tap(find.byKey(const Key('reply-stop')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('reply-send')));
      await t.pumpAndSettle();
      expect(upload.purposes, ['POST']);
      expect(repo.echoed, ['p1:asset-m1']);
      expect(find.text('3'), findsOneWidget);
      expect(find.text('Compartido en tu perfil'), findsOneWidget);
    });

    testWidgets('no se ofrece en lo no público ni en un Echo', (t) async {
      await pump(t, post({'audience': 'FOLLOWERS'}));
      expect(find.byKey(const Key('echo-p1')), findsNothing);
      await pump(
          t,
          post({
            'echoOf': {'id': 'o', 'unavailable': true}
          }));
      expect(find.byKey(const Key('echo-p1')), findsNothing);
    });

    testWidgets('un Echo muestra la tarjeta del original y su estado',
        (t) async {
      await pump(
          t,
          post({
            'echoOf': {
              'id': 'o1',
              'title': 'Original',
              'listenMode': 'ONE_LISTEN',
              'author': {'id': 'x', 'username': 'ana', 'displayName': null},
            }
          }));
      expect(
          find.text('Echo de @ana · «Original» · OneListen'), findsOneWidget);
      await pump(
          t,
          post({
            'echoOf': {'id': 'o1', 'unavailable': true}
          }));
      expect(find.text('La publicación original ya no está disponible'),
          findsOneWidget);
    });
  });
}

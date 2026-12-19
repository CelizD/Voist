import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:voist/features/posts/data/posts_repository_impl.dart';
import 'package:voist/features/drafts/data/file_draft_store.dart';
import 'package:voist/features/drafts/domain/draft.dart';
import 'package:voist/features/posts/data/upload_service.dart';
import 'package:voist/features/posts/presentation/publish_screen.dart';
import 'package:voist/features/recorder/data/recorder_service.dart';
import 'package:voist/features/recorder/presentation/recorder_screen.dart';

import 'support/fakes.dart';

class _NoDrafts implements DraftStore {
  @override
  Future<List<Draft>> list() async => [];
  @override
  Future<Draft> save(Draft d) async => d;
  @override
  Future<void> delete(String id) async {}
}

class _FakePreview implements PreviewPlayer {
  @override
  Future<void> load(String path) async {}
  @override
  Future<void> play() async {}
  @override
  Future<void> pause() async {}
  @override
  Future<void> seek(Duration p) async {}
  @override
  Stream<bool> get playing => const Stream.empty();
  @override
  Stream<Duration> get position => const Stream.empty();
  @override
  Future<void> dispose() async {}
}

void main() {
  testWidgets(
      'grabadora: grabar → terminar → vista previa → continuar a publicar',
      (tester) async {
    final rec = FakeRecorder();
    final router = GoRouter(routes: [
      GoRoute(path: '/', builder: (_, __) => const RecorderScreen()),
      GoRoute(
        path: '/publish',
        builder: (_, s) =>
            Scaffold(body: Text('publicar ${(s.extra! as PublishArgs).path}')),
      ),
    ]);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          recorderServiceProvider.overrideWithValue(rec),
          recordingPathProvider.overrideWithValue(() async => '/tmp/x.m4a'),
          previewPlayerFactoryProvider.overrideWithValue(_FakePreview.new),
        ],
        child: MaterialApp.router(routerConfig: router),
      ),
    );

    expect(find.text('0:00'), findsOneWidget);
    await tester.tap(find.byKey(const Key('rec-main')));
    await tester.pump();
    expect(find.text('Grabando…'), findsOneWidget);

    await tester.pump(const Duration(seconds: 3));
    expect(find.text('0:03'), findsOneWidget);

    await tester.tap(find.byKey(const Key('rec-pause')));
    await tester.pump();
    expect(find.text('En pausa'), findsOneWidget);
    await tester.tap(find.byKey(const Key('rec-pause')));
    await tester.pump();

    await tester.tap(find.byKey(const Key('rec-main')));
    await tester.pump();
    expect(find.text('Listo para escuchar'), findsOneWidget);
    expect(find.byKey(const Key('preview-continue')), findsOneWidget);

    await tester.tap(find.byKey(const Key('preview-continue')));
    await tester.pumpAndSettle();
    expect(find.text('publicar /tmp/rec.m4a'), findsOneWidget);
  });

  testWidgets('grabadora: "Repetir" vuelve a empezar', (tester) async {
    final rec = FakeRecorder();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          recorderServiceProvider.overrideWithValue(rec),
          recordingPathProvider.overrideWithValue(() async => '/tmp/x.m4a'),
          previewPlayerFactoryProvider.overrideWithValue(_FakePreview.new),
        ],
        child: const MaterialApp(home: RecorderScreen()),
      ),
    );
    await tester.tap(find.byKey(const Key('rec-main')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('rec-main')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('preview-redo')));
    await tester.pump();
    expect(find.text('0:00'), findsOneWidget);
    expect(find.byKey(const Key('preview-continue')), findsNothing);
  });

  testWidgets('grabadora: sin permiso muestra el aviso', (tester) async {
    final rec = FakeRecorder()..permission = false;
    await tester.pumpWidget(
      ProviderScope(
        overrides: [recorderServiceProvider.overrideWithValue(rec)],
        child: const MaterialApp(home: RecorderScreen()),
      ),
    );
    await tester.tap(find.byKey(const Key('rec-main')));
    await tester.pump();
    expect(find.byKey(const Key('rec-error')), findsOneWidget);
    expect(find.textContaining('permiso del micrófono'), findsOneWidget);
  });

  testWidgets(
      'publicar: envía título, categoría, audiencia y OneListen; vuelve al perfil',
      (tester) async {
    final posts = FakePostsRepository();
    final upload = _StubUpload();
    final router = GoRouter(
      initialLocation: '/publish',
      routes: [
        GoRoute(
          path: '/publish',
          builder: (_, __) => const PublishScreen(
            args: PublishArgs(
                path: '/tmp/rec.m4a', duration: Duration(seconds: 42)),
          ),
        ),
        GoRoute(
            path: '/profile',
            builder: (_, __) => const Scaffold(body: Text('perfil'))),
      ],
    );
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          postsRepositoryProvider.overrideWithValue(posts),
          uploadServiceProvider.overrideWithValue(upload),
          draftStoreProvider.overrideWithValue(_NoDrafts()),
        ],
        child: MaterialApp.router(routerConfig: router),
      ),
    );

    expect(find.text('Audio de 0:42'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('pub-title')), 'Mi título');
    await tester.tap(find.byKey(const Key('pub-onelisten')));
    await tester.pump();

    await tester.tap(find.byKey(const Key('pub-audience')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Seguidores').last);
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.byKey(const Key('pub-reply-policy')));
    await tester.tap(find.byKey(const Key('pub-reply-policy')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Solo quienes me siguen').last);
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.byKey(const Key('pub-submit')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('pub-submit')));
    await tester.pumpAndSettle();

    expect(posts.created.single, {
      'assetId': 'asset-9',
      'title': 'Mi título',
      'description': '',
      'category': null,
      'audience': 'FOLLOWERS',
      'listenMode': 'ONE_LISTEN',
      'replyPolicy': 'FOLLOWERS',
    });
    expect(find.text('perfil'), findsOneWidget);
  });

  testWidgets('publicar: si falla, muestra el error y permite reintentar',
      (tester) async {
    tester.view.physicalSize =
        const Size(800, 1800); // el formulario ya no cabe en 600 px
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final posts = FakePostsRepository()..createError = Exception('boom');
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          postsRepositoryProvider.overrideWithValue(posts),
          uploadServiceProvider.overrideWithValue(_StubUpload()),
          draftStoreProvider.overrideWithValue(_NoDrafts()),
        ],
        child: const MaterialApp(
          home: PublishScreen(
              args: PublishArgs(
                  path: '/tmp/rec.m4a', duration: Duration(seconds: 5))),
        ),
      ),
    );
    await tester.ensureVisible(find.byKey(const Key('pub-submit')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('pub-submit')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('pub-error')), findsOneWidget);
    expect(find.text('Reintentar'), findsOneWidget);
  });
}

class _StubUpload extends UploadService {
  _StubUpload() : super(Dio(), Dio());

  @override
  Future<UploadResult> upload(
    File file, {
    String purpose = 'POST',
    String contentType = 'audio/mp4',
    Duration? trimStart,
    Duration? trimEnd,
    void Function(double progress)? onProgress,
    void Function()? onProcessing,
  }) async =>
      const UploadResult('asset-9', 4000, [1, 2, 3]);
}

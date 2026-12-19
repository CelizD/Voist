import 'dart:async';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:voist/core/network/api_client.dart';
import 'package:voist/features/auth/data/auth_repository_impl.dart';
import 'package:voist/features/interactions/data/interactions_repository_impl.dart';
import 'package:voist/features/interactions/domain/interactions.dart';
import 'package:voist/features/interactions/presentation/like_button.dart';
import 'package:voist/features/interactions/presentation/replies_screen.dart';
import 'package:voist/features/playback/data/audio_engine.dart';
import 'package:voist/features/posts/data/upload_service.dart';
import 'package:voist/features/posts/domain/post.dart';
import 'package:voist/features/recorder/data/recorder_service.dart';

import 'player_test.dart' show FakeEngine;
import 'support/fakes.dart';

class FakeInteractions implements InteractionsRepository {
  final calls = <String>[];
  Object? likeError;
  Completer<void>? gate;
  int likes = 5;
  List<Reply> items = [];
  Object? createError;
  int created = 0;

  @override
  Future<int> like(String postId) async {
    calls.add('like');
    await gate?.future;
    if (likeError != null) throw likeError!;
    return ++likes;
  }

  @override
  Future<int> unlike(String postId) async {
    calls.add('unlike');
    await gate?.future;
    if (likeError != null) throw likeError!;
    return --likes;
  }

  @override
  Future<ReplyPage> replies(String postId, {String? cursor}) async =>
      ReplyPage(List.of(items), null);

  @override
  Future<Reply> createReply(String postId, String assetId) async {
    calls.add('create:$assetId');
    if (createError != null) throw createError!;
    created++;
    final r = reply('new$created', 'u1', 'ana');
    items = [...items, r];
    return r;
  }

  @override
  Future<void> deleteReply(String replyId) async {
    calls.add('delete:$replyId');
    items = items.where((r) => r.id != replyId).toList();
  }

  @override
  Future<String> replyUrl(String replyId) async {
    calls.add('url:$replyId');
    return 'https://s3/$replyId.m4a';
  }
}

Reply reply(String id, String authorId, String username) => Reply.fromJson({
      'id': id,
      'postId': 'p1',
      'author': {'id': authorId, 'username': username, 'displayName': null},
      'durationMs': 7000,
      'waveform': [10, 50, 90],
    });

class StubUpload extends UploadService {
  StubUpload() : super(Dio(), Dio());
  final purposes = <String>[];

  @override
  Future<UploadResult> upload(
    File file, {
    String purpose = 'POST',
    String contentType = 'audio/mp4',
    Duration? trimStart,
    Duration? trimEnd,
    void Function(double progress)? onProgress,
    void Function()? onProcessing,
  }) async {
    purposes.add(purpose);
    return const UploadResult('asset-r1', 7000, [1, 2]);
  }
}

Post post({bool liked = false, int likes = 5, String author = 'bob'}) {
  final j = postJson();
  j['counts'] = {'plays': 1, 'likes': likes, 'replies': 2};
  j['viewer'] = {'liked': liked, 'listened': false, 'locked': false};
  j['author'] = {'id': 'id-$author', 'username': author, 'displayName': null};
  return Post.fromJson(j);
}

Future<void> pumpLike(WidgetTester t, FakeInteractions repo, Post p) async {
  await t.pumpWidget(ProviderScope(
    overrides: [interactionsRepositoryProvider.overrideWithValue(repo)],
    child: MaterialApp(home: Scaffold(body: LikeButton(post: p))),
  ));
}

void main() {
  test('Post.fromJson lee si ya le di me gusta', () {
    expect(post(liked: true).liked, isTrue);
    expect(Post.fromJson(postJson()).liked, isFalse);
  });

  group('LikeButton', () {
    testWidgets('responde al instante y luego usa el total del servidor',
        (t) async {
      final repo = FakeInteractions()..gate = Completer<void>();
      await pumpLike(t, repo, post());
      expect(find.text('5'), findsOneWidget);
      await t.tap(find.byKey(const Key('like-p1')));
      await t.pump();
      expect(find.text('6'),
          findsOneWidget); // optimista, antes de que responda el servidor
      expect(find.byIcon(Icons.favorite), findsOneWidget);
      repo.gate!.complete();
      await t.pumpAndSettle();
      expect(find.text('6'), findsOneWidget);
      expect(repo.calls, ['like']);
    });

    testWidgets('quitar el me gusta llama a unlike', (t) async {
      final repo = FakeInteractions();
      await pumpLike(t, repo, post(liked: true));
      expect(find.byIcon(Icons.favorite), findsOneWidget);
      await t.tap(find.byKey(const Key('like-p1')));
      await t.pumpAndSettle();
      expect(repo.calls, ['unlike']);
      expect(find.byIcon(Icons.favorite_border), findsOneWidget);
      expect(find.text('4'), findsOneWidget);
    });

    testWidgets('si falla, revierte y avisa', (t) async {
      final repo = FakeInteractions()
        ..likeError = const ApiException('Sin conexión', code: 'NETWORK');
      await pumpLike(t, repo, post());
      await t.tap(find.byKey(const Key('like-p1')));
      await t.pumpAndSettle();
      expect(find.text('5'), findsOneWidget);
      expect(find.byIcon(Icons.favorite_border), findsOneWidget);
      expect(find.text('Sin conexión'), findsOneWidget);
    });

    testWidgets('toques repetidos mientras hay una petición no se duplican',
        (t) async {
      final repo = FakeInteractions()..gate = Completer<void>();
      await pumpLike(t, repo, post());
      for (var i = 0; i < 4; i++) {
        await t.tap(find.byKey(const Key('like-p1')));
        await t.pump();
      }
      repo.gate!.complete();
      await t.pumpAndSettle();
      expect(repo.calls, ['like']);
    });
  });

  group('Respuestas', () {
    late FakeInteractions repo;
    late FakeRecorder rec;
    late StubUpload upload;

    Future<void> pumpWith(WidgetTester t, Post p) async {
      await t.pumpWidget(ProviderScope(
        overrides: [
          authRepositoryProvider
              .overrideWithValue(FakeAuthRepository(restored: ana)),
          interactionsRepositoryProvider.overrideWithValue(repo),
          recorderServiceProvider.overrideWithValue(rec),
          recordingPathProvider.overrideWithValue(() async => '/tmp/r.m4a'),
          uploadServiceProvider.overrideWithValue(upload),
          audioEngineFactoryProvider.overrideWithValue(() => FakeEngine()),
        ],
        child: MaterialApp(home: RepliesScreen(post: p)),
      ));
      await t.pumpAndSettle();
    }

    Future<void> pumpReplies(WidgetTester t, Post p,
        {List<Reply> items = const []}) async {
      repo = FakeInteractions()..items = items;
      rec = FakeRecorder();
      upload = StubUpload();
      return pumpWith(t, p);
    }

    testWidgets('sin respuestas invita a ser la primera voz', (t) async {
      await pumpReplies(t, post());
      expect(find.byKey(const Key('no-replies')), findsOneWidget);
    });

    testWidgets(
        'solo puede borrar la autora de la respuesta o el autor del hilo',
        (t) async {
      await pumpReplies(t, post(author: 'bob'),
          items: [reply('r1', 'u1', 'ana'), reply('r2', 'u9', 'cami')]);
      expect(find.byKey(const Key('reply-delete-r1')), findsOneWidget); // mía
      expect(find.byKey(const Key('reply-delete-r2')), findsNothing); // ajena
    });

    testWidgets('el autor del hilo borra cualquier respuesta', (t) async {
      await pumpReplies(t, post(author: 'ana'),
          items: [reply('r2', 'u9', 'cami')]);
      await t.tap(find.byKey(const Key('reply-delete-r2')));
      await t.pumpAndSettle();
      expect(repo.calls, contains('delete:r2'));
      expect(find.byKey(const Key('no-replies')), findsOneWidget);
    });

    testWidgets(
        'tocar play pide una URL firmada y carga el audio solo entonces',
        (t) async {
      await pumpReplies(t, post(), items: [reply('r1', 'u9', 'cami')]);
      expect(repo.calls, isNot(contains('url:r1'))); // nada se precarga
      await t.tap(find.byKey(const Key('reply-play-r1')));
      await t.pumpAndSettle();
      expect(repo.calls, contains('url:r1'));
      expect(find.byIcon(Icons.pause_circle_filled), findsOneWidget);
    });

    testWidgets(
        'responder: graba, sube como REPLY, crea la respuesta y la muestra',
        (t) async {
      await pumpReplies(t, post());
      await t.tap(find.byKey(const Key('reply-fab')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('reply-record')));
      await t.pump();
      expect(find.text('Grabando…'), findsOneWidget);
      await t.tap(find.byKey(const Key('reply-stop')));
      await t.pumpAndSettle();
      expect(find.text('Lista para enviar'), findsOneWidget);
      await t.tap(find.byKey(const Key('reply-send')));
      await t.pumpAndSettle();
      expect(upload.purposes, ['REPLY']);
      expect(repo.calls, contains('create:asset-r1'));
      expect(find.byKey(const Key('reply-record')),
          findsNothing); // se cerró la hoja
      expect(find.byKey(const Key('reply-play-new1')), findsOneWidget);
    });

    testWidgets(
        'si crear falla, conserva el audio subido y el reintento no vuelve a subirlo',
        (t) async {
      await pumpReplies(t, post());
      repo.createError = const ApiException('Sin conexión', code: 'NETWORK');
      await t.tap(find.byKey(const Key('reply-fab')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('reply-record')));
      await t.pump();
      await t.tap(find.byKey(const Key('reply-stop')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('reply-send')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('reply-composer-error')), findsOneWidget);
      repo.createError = null;
      await t.tap(find.byKey(const Key('reply-send')));
      await t.pumpAndSettle();
      expect(upload.purposes, ['REPLY']); // una sola subida
      expect(repo.created, 1);
    });

    testWidgets('sin permiso de micrófono muestra el aviso', (t) async {
      await pumpReplies(t, post());
      rec.permission = false;
      await t.tap(find.byKey(const Key('reply-fab')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('reply-record')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('reply-composer-error')), findsOneWidget);
    });
  });
}

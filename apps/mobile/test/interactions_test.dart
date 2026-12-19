import 'dart:async';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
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
  Future<void> save(String postId) async {}

  @override
  Future<void> unsave(String postId) async {}

  @override
  Future<PostPage> saved({String? cursor}) async => const PostPage([], null);

  bool? lastTop;

  @override
  Future<ReplyPage> replies(String postId,
      {String? cursor, bool top = false}) async {
    calls.add('replies:${top ? 'top' : 'oldest'}');
    lastTop = top;
    final list = List.of(items);
    if (top) list.sort((a, b) => b.likes.compareTo(a.likes));
    return ReplyPage(list, null);
  }

  Map<String, ReplyContext> contexts = {};

  @override
  Future<ReplyContext> replyContext(String replyId) async {
    calls.add('ctx:$replyId');
    final c = contexts[replyId];
    if (c == null) throw const ApiException('no existe', status: 404);
    return c;
  }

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

  // Hilos y me gusta en respuestas.
  Object? replyLikeError;
  int replyLikes = 0;
  Map<String, List<Reply>> threads = {};
  Object? threadError;

  @override
  Future<int> likeReply(String replyId) async {
    calls.add('rlike:$replyId');
    if (replyLikeError != null) throw replyLikeError!;
    return ++replyLikes;
  }

  @override
  Future<int> unlikeReply(String replyId) async {
    calls.add('runlike:$replyId');
    if (replyLikeError != null) throw replyLikeError!;
    return --replyLikes;
  }

  /// Tamaño de página del hilo en las pruebas (0 = todo de una vez).
  int threadPage = 0;

  @override
  Future<ReplyPage> thread(String replyId, {String? cursor}) async {
    calls.add('thread:$replyId:${cursor ?? '-'}');
    if (threadError != null) throw threadError!;
    final all = threads[replyId] ?? const <Reply>[];
    if (threadPage == 0) return ReplyPage(List.of(all), null);
    final from = cursor == null ? 0 : int.parse(cursor);
    final to = (from + threadPage).clamp(0, all.length);
    return ReplyPage(all.sublist(from, to), to < all.length ? '$to' : null);
  }

  @override
  Future<Reply> createThreadReply(String replyId, String assetId) async {
    calls.add('tcreate:$replyId:$assetId');
    final r = Reply.fromJson(
        {...replyJson('t${++created}', 'u1', 'ana'), 'parentId': replyId});
    threads = {
      ...threads,
      replyId: [...(threads[replyId] ?? const []), r]
    };
    // La principal pasa a tener una respuesta más.
    items = [
      for (final x in items)
        x.id == replyId
            ? Reply.fromJson({
                ...replyJson(x.id, x.authorId, x.authorUsername),
                'counts': {'likes': x.likes, 'replies': x.replies + 1}
              })
            : x
    ];
    return r;
  }

  @override
  Future<String> replyUrl(String replyId) async {
    calls.add('url:$replyId');
    return 'https://s3/$replyId.m4a';
  }
}

Map<String, dynamic> replyJson(String id, String authorId, String username,
        {int likes = 0, int replies = 0, bool liked = false}) =>
    {
      'id': id,
      'postId': 'p1',
      'author': {'id': authorId, 'username': username, 'displayName': null},
      'durationMs': 7000,
      'waveform': [10, 50, 90],
      'counts': {'likes': likes, 'replies': replies},
      'viewer': {'liked': liked},
    };

Reply reply(String id, String authorId, String username,
        {int likes = 0, int replies = 0, bool liked = false}) =>
    Reply.fromJson(replyJson(id, authorId, username,
        likes: likes, replies: replies, liked: liked));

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

    testWidgets(
        'me gusta en una respuesta: optimista, total del servidor y revierte si falla',
        (t) async {
      await pumpReplies(t, post(),
          items: [reply('r1', 'u9', 'cami', likes: 2)]);
      expect(find.text('2'), findsOneWidget);
      repo.replyLikes = 2;
      await t.tap(find.byKey(const Key('reply-like-r1')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('reply-like-count-r1')), findsOneWidget);
      expect(find.text('3'), findsOneWidget);
      expect(find.byIcon(Icons.favorite), findsOneWidget);
      await t.tap(find.byKey(const Key('reply-like-r1')));
      await t.pumpAndSettle();
      expect(repo.calls, containsAllInOrder(['rlike:r1', 'runlike:r1']));
      expect(find.text('2'), findsOneWidget);

      repo.replyLikeError = const ApiException('sin red');
      await t.tap(find.byKey(const Key('reply-like-r1')));
      await t.pumpAndSettle();
      expect(find.text('2'), findsOneWidget); // revertido
      expect(find.text('sin red'), findsOneWidget);
    });

    testWidgets('una respuesta ya marcada empieza con el corazón lleno',
        (t) async {
      await pumpReplies(t, post(),
          items: [reply('r1', 'u9', 'cami', likes: 1, liked: true)]);
      expect(find.byIcon(Icons.favorite), findsOneWidget);
    });

    testWidgets('el hilo se despliega al pedirlo y se oculta', (t) async {
      await pumpReplies(t, post(),
          items: [reply('r1', 'u9', 'cami', replies: 2)]);
      repo.threads = {
        'r1': [reply('c1', 'u8', 'dani'), reply('c2', 'u7', 'eva')]
      };
      expect(repo.calls, isNot(contains('thread:r1:-'))); // nada se precarga
      expect(find.text('2 respuestas'), findsOneWidget);
      await t.tap(find.byKey(const Key('reply-thread-r1')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('reply-play-c1')), findsOneWidget);
      expect(find.byKey(const Key('reply-play-c2')), findsOneWidget);
      await t.tap(find.byKey(const Key('reply-thread-r1')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('reply-play-c1')), findsNothing);
    });

    testWidgets('error al cargar el hilo con reintento', (t) async {
      await pumpReplies(t, post(),
          items: [reply('r1', 'u9', 'cami', replies: 1)]);
      repo.threadError = const ApiException('sin red');
      await t.tap(find.byKey(const Key('reply-thread-r1')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('thread-error-r1')), findsOneWidget);
      repo.threadError = null;
      repo.threads = {
        'r1': [reply('c1', 'u8', 'dani')]
      };
      await t.tap(find.byKey(const Key('thread-retry-r1')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('reply-play-c1')), findsOneWidget);
    });

    testWidgets('responder a una respuesta: sube como REPLY y muestra el hilo',
        (t) async {
      await pumpReplies(t, post(), items: [reply('r1', 'u9', 'cami')]);
      await t.tap(find.byKey(const Key('reply-answer-r1')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('reply-record')));
      await t.pump();
      await t.tap(find.byKey(const Key('reply-stop')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('reply-send')));
      await t.pumpAndSettle();
      expect(upload.purposes, ['REPLY']);
      expect(repo.calls, contains('tcreate:r1:asset-r1'));
      expect(find.byKey(const Key('reply-play-t1')), findsOneWidget);
      expect(find.text('Ocultar respuestas'), findsOneWidget);
    });

    testWidgets(
        'en el hilo, la autora y el autor de la publicación pueden borrar',
        (t) async {
      await pumpReplies(t, post(author: 'bob'),
          items: [reply('r1', 'u9', 'cami', replies: 2)]);
      repo.threads = {
        'r1': [reply('c1', 'u1', 'ana'), reply('c2', 'u7', 'eva')]
      };
      await t.tap(find.byKey(const Key('reply-thread-r1')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('reply-delete-c1')), findsOneWidget); // mía
      expect(find.byKey(const Key('reply-delete-c2')), findsNothing); // ajena
      await t.tap(find.byKey(const Key('reply-delete-c1')));
      await t.pumpAndSettle();
      expect(repo.calls, contains('delete:c1'));
    });

    testWidgets(
        'el hilo se pagina: «Ver más respuestas» pide la siguiente página',
        (t) async {
      t.view.physicalSize = const Size(800, 1400);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      await pumpReplies(t, post(),
          items: [reply('r1', 'u9', 'cami', replies: 3)]);
      repo.threadPage = 2;
      repo.threads = {
        'r1': [
          reply('c1', 'u8', 'dani'),
          reply('c2', 'u7', 'eva'),
          reply('c3', 'u6', 'fer')
        ]
      };
      await t.tap(find.byKey(const Key('reply-thread-r1')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('reply-play-c2')), findsOneWidget);
      expect(find.byKey(const Key('reply-play-c3')), findsNothing);
      await t.tap(find.byKey(const Key('thread-more-r1')));
      await t.pumpAndSettle();
      expect(repo.calls, contains('thread:r1:2'));
      expect(find.byKey(const Key('reply-play-c3')), findsOneWidget);
      expect(find.byKey(const Key('thread-more-r1')), findsNothing);
    });

    testWidgets('los hilos se anidan: una respuesta del hilo abre el suyo',
        (t) async {
      await pumpReplies(t, post(),
          items: [reply('r1', 'u9', 'cami', replies: 1)]);
      repo.threads = {
        'r1': [
          Reply.fromJson({
            ...replyJson('c1', 'u8', 'dani', replies: 1),
            'parentId': 'r1',
            'depth': 1
          })
        ],
        'c1': [
          Reply.fromJson(
              {...replyJson('g1', 'u7', 'eva'), 'parentId': 'c1', 'depth': 2})
        ],
      };
      await t.tap(find.byKey(const Key('reply-thread-r1')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('reply-play-g1')), findsNothing);
      await t.tap(find.byKey(const Key('reply-thread-c1')));
      await t.pumpAndSettle();
      expect(repo.calls, contains('thread:c1:-'));
      expect(find.byKey(const Key('reply-play-g1')), findsOneWidget);
    });

    testWidgets('ordenar por más gustadas pide sort=top y reordena', (t) async {
      await pumpReplies(t, post(), items: [
        reply('r1', 'u9', 'cami', likes: 1),
        reply('r2', 'u8', 'dani', likes: 9)
      ]);
      expect(repo.lastTop, isFalse);
      double y(String id) => t.getTopLeft(find.byKey(Key('reply-play-$id'))).dy;
      expect(y('r1'), lessThan(y('r2')));
      await t.tap(find.byKey(const Key('sort-top')));
      await t.pumpAndSettle();
      expect(repo.lastTop, isTrue);
      expect(y('r2'), lessThan(y('r1')));
      await t.tap(find.byKey(const Key('sort-oldest')));
      await t.pumpAndSettle();
      expect(repo.lastTop, isFalse);
    });

    group('ThreadScreen', () {
      Future<void> pumpThread(WidgetTester t, ReplyContext? ctx) async {
        repo = FakeInteractions();
        if (ctx != null) repo.contexts = {ctx.reply.id: ctx};
        repo.threads = {
          'c1': [reply('g1', 'u7', 'eva')]
        };
        rec = FakeRecorder();
        upload = StubUpload();
        final router = GoRouter(routes: [
          GoRoute(
              path: '/', builder: (_, __) => const ThreadScreen(replyId: 'c1')),
          GoRoute(
              path: '/p/:id/replies',
              builder: (_, s) => Text('post ${s.pathParameters['id']}',
                  key: const Key('post-open'))),
        ]);
        await t.pumpWidget(ProviderScope(
          overrides: [
            authRepositoryProvider
                .overrideWithValue(FakeAuthRepository(restored: ana)),
            interactionsRepositoryProvider.overrideWithValue(repo),
            audioEngineFactoryProvider.overrideWithValue(() => FakeEngine()),
          ],
          child: MaterialApp.router(routerConfig: router),
        ));
        await t.pumpAndSettle();
      }

      ReplyContext context0({bool withParent = true}) => ReplyContext(
            reply: Reply.fromJson({
              ...replyJson('c1', 'u8', 'dani', replies: 1),
              'parentId': withParent ? 'r1' : null,
              'depth': withParent ? 1 : 0
            }),
            parent: withParent ? reply('r1', 'u9', 'cami') : null,
            postId: 'p1',
            postTitle: 'Mi historia',
            postAuthorId: 'u1', // yo (ana)
          );

      testWidgets('muestra a quién contestaba y el hilo ya abierto', (t) async {
        await pumpThread(t, context0());
        expect(find.text('En respuesta a'), findsOneWidget);
        expect(find.byKey(const Key('reply-play-r1')), findsOneWidget);
        expect(find.byKey(const Key('reply-play-c1')), findsOneWidget);
        expect(find.byKey(const Key('reply-play-g1')), findsOneWidget);
        // Soy la autora de la publicación: puedo borrar la respuesta.
        expect(find.byKey(const Key('reply-delete-c1')), findsOneWidget);
      });

      testWidgets('sin respuesta previa no hay «En respuesta a»', (t) async {
        await pumpThread(t, context0(withParent: false));
        expect(find.text('En respuesta a'), findsNothing);
      });

      testWidgets('el botón lleva a la publicación', (t) async {
        await pumpThread(t, context0());
        await t.tap(find.byKey(const Key('thread-open-post')));
        await t.pumpAndSettle();
        expect(find.text('post p1'), findsOneWidget);
      });

      testWidgets('si la respuesta ya no existe lo dice', (t) async {
        await pumpThread(t, null);
        expect(
            find.text('Esta respuesta ya no está disponible'), findsOneWidget);
      });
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

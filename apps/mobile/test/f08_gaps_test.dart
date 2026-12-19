import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:voist/core/network/api_client.dart';
import 'package:voist/features/auth/data/auth_repository_impl.dart';
import 'package:voist/features/interactions/data/interactions_repository_impl.dart';
import 'package:voist/features/interactions/domain/interactions.dart';
import 'package:voist/features/interactions/presentation/replies_screen.dart';
import 'package:voist/features/interactions/presentation/save_button.dart';
import 'package:voist/features/interactions/presentation/saved_screen.dart';
import 'package:voist/features/notifications/domain/notifications.dart';
import 'package:voist/features/posts/domain/post.dart';

import 'support/fakes.dart';

class FakeSaves extends Fake implements InteractionsRepository {
  final calls = <String>[];
  Object? error;
  Completer<void>? gate;
  List<PostPage> pages = [];
  final cursors = <String?>[];

  @override
  Future<void> save(String postId) async {
    calls.add('save:$postId');
    await gate?.future;
    if (error != null) throw error!;
  }

  @override
  Future<void> unsave(String postId) async {
    calls.add('unsave:$postId');
    await gate?.future;
    if (error != null) throw error!;
  }

  @override
  Future<PostPage> saved({String? cursor}) async {
    cursors.add(cursor);
    if (error != null) throw error!;
    if (pages.isEmpty) return const PostPage([], null);
    return pages[cursor == null ? 0 : int.parse(cursor)];
  }

  @override
  Future<ReplyPage> replies(String postId,
          {String? cursor, bool top = false}) async =>
      const ReplyPage([], null);
}

Post post({Map<String, dynamic> extra = const {}, String id = 'p1'}) =>
    Post.fromJson({...postJson(id: id), ...extra});

void main() {
  group('modelo', () {
    test('lee guardado, permisos y menciones; sin dato asume lo permisivo', () {
      final p = post(extra: {
        'replyPolicy': 'FOLLOWERS',
        'mentions': ['ana', 'luis'],
        'viewer': {'saved': true, 'canReply': false},
      });
      expect(p.saved, isTrue);
      expect(p.canReply, isFalse);
      expect(p.replyPolicy, 'FOLLOWERS');
      expect(p.mentions, ['ana', 'luis']);
      final d = post();
      expect(d.saved, isFalse);
      expect(d.canReply, isTrue); // las listas de perfil no lo traen
      expect(d.replyPolicy, 'EVERYONE');
      expect(d.mentions, isEmpty);
    });

    test('el aviso de mención se entiende y abre la publicación', () {
      final n = AppNotification.fromJson({
        'id': 'n1',
        'type': 'MENTION',
        'actor': {'username': 'kira', 'displayName': 'Kira'},
        'postId': 'p9',
        'postTitle': 'Mi historia',
        'createdAt': '2026-01-01T00:00:00Z',
        'read': false,
      });
      expect(n.kind, NotificationKind.mention);
      expect(n.text, 'Kira te mencionó en «Mi historia»');
      expect(n.opensPost, isTrue);
      expect(n.opensReply, isFalse);
    });
  });

  group('SaveButton', () {
    Future<FakeSaves> pump(WidgetTester t, Post p, {FakeSaves? repo}) async {
      repo ??= FakeSaves();
      await t.pumpWidget(ProviderScope(
        overrides: [interactionsRepositoryProvider.overrideWithValue(repo)],
        child: MaterialApp(home: Scaffold(body: SaveButton(post: p))),
      ));
      return repo;
    }

    testWidgets('guarda al instante y vuelve a quitar', (t) async {
      final repo = await pump(t, post());
      expect(find.byIcon(Icons.bookmark_border), findsOneWidget);
      await t.tap(find.byKey(const Key('save-p1')));
      await t.pump();
      expect(find.byIcon(Icons.bookmark), findsOneWidget);
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('save-p1')));
      await t.pumpAndSettle();
      expect(find.byIcon(Icons.bookmark_border), findsOneWidget);
      expect(repo.calls, ['save:p1', 'unsave:p1']);
    });

    testWidgets('arranca guardada si el servidor lo dice', (t) async {
      await pump(
          t,
          post(extra: {
            'viewer': {'saved': true}
          }));
      expect(find.byIcon(Icons.bookmark), findsOneWidget);
    });

    testWidgets('si falla, revierte y avisa', (t) async {
      final repo = FakeSaves()..error = const ApiException('Sin conexión');
      await pump(t, post(), repo: repo);
      await t.tap(find.byKey(const Key('save-p1')));
      await t.pumpAndSettle();
      expect(find.byIcon(Icons.bookmark_border), findsOneWidget);
      expect(find.text('Sin conexión'), findsOneWidget);
    });

    testWidgets('ignora toques mientras hay una petición en curso', (t) async {
      final repo = FakeSaves()..gate = Completer<void>();
      await pump(t, post(), repo: repo);
      await t.tap(find.byKey(const Key('save-p1')));
      await t.pump();
      await t.tap(find.byKey(const Key('save-p1')));
      await t.pump();
      expect(repo.calls, ['save:p1']);
      repo.gate!.complete();
      await t.pumpAndSettle();
    });
  });

  group('SavedScreen', () {
    Future<FakeSaves> pump(WidgetTester t, FakeSaves repo) async {
      await t.pumpWidget(ProviderScope(
        overrides: [
          authRepositoryProvider
              .overrideWithValue(FakeAuthRepository(restored: ana)),
          interactionsRepositoryProvider.overrideWithValue(repo),
        ],
        child: const MaterialApp(home: SavedScreen()),
      ));
      await t.pumpAndSettle();
      return repo;
    }

    testWidgets('vacía explica que no hay nada', (t) async {
      await pump(t, FakeSaves());
      expect(find.byKey(const Key('saved-empty')), findsOneWidget);
    });

    testWidgets('lista y pagina con el cursor', (t) async {
      final repo = FakeSaves()
        ..pages = [
          PostPage([
            post(id: 'a', extra: {'title': 'Primera'})
          ], '1'),
          PostPage([
            post(id: 'b', extra: {'title': 'Segunda'})
          ], null),
        ];
      await pump(t, repo);
      expect(find.text('Primera'), findsOneWidget);
      await t.ensureVisible(find.byKey(const Key('saved-more')));
      await t.tap(find.byKey(const Key('saved-more')));
      await t.pumpAndSettle();
      expect(repo.cursors, [null, '1']);
      expect(find.text('Primera'), findsOneWidget);
      expect(find.text('Segunda'), findsOneWidget);
      expect(find.byKey(const Key('saved-more')), findsNothing);
    });

    testWidgets('error con reintento', (t) async {
      final repo = FakeSaves()..error = const ApiException('sin red');
      await pump(t, repo);
      expect(find.byKey(const Key('saved-error')), findsOneWidget);
      repo.error = null;
      await t.tap(find.byKey(const Key('saved-retry')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('saved-empty')), findsOneWidget);
    });
  });

  group('permisos para responder', () {
    Future<void> pump(WidgetTester t, Post p) async {
      await t.pumpWidget(ProviderScope(
        overrides: [
          authRepositoryProvider
              .overrideWithValue(FakeAuthRepository(restored: ana)),
          interactionsRepositoryProvider.overrideWithValue(FakeSaves()),
        ],
        child: MaterialApp(home: RepliesScreen(post: p)),
      ));
      await t.pumpAndSettle();
    }

    testWidgets('con permiso se ve el botón Responder', (t) async {
      await pump(t, post());
      expect(find.byKey(const Key('reply-fab')), findsOneWidget);
    });

    testWidgets('sin permiso no se ofrece responder', (t) async {
      await pump(
          t,
          post(extra: {
            'replyPolicy': 'NOBODY',
            'viewer': {'canReply': false},
          }));
      expect(find.byKey(const Key('reply-fab')), findsNothing);
    });
  });
}

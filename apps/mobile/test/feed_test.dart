import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:voist/core/network/api_client.dart';
import 'package:voist/features/feed/data/feed_repository.dart';
import 'package:voist/features/feed/presentation/feed_screens.dart';
import 'package:voist/features/playback/data/audio_engine.dart';
import 'package:voist/features/playback/data/playback_repository_impl.dart';
import 'package:voist/features/posts/domain/post.dart';

import 'player_test.dart' show FakeEngine, FakePlayback;
import 'support/fakes.dart';

Map<String, dynamic> item(String id, String title,
    {bool locked = false, String name = 'bob'}) {
  final j = postJson(id: id, title: title);
  j['author'] = {
    'id': 'id-$name',
    'username': name,
    'displayName': name == 'bob' ? 'Bob Rivera' : null
  };
  j['viewer'] = {'listened': locked, 'locked': locked};
  return j;
}

Map<String, dynamic> page(List<Map<String, dynamic>> items, [String? next]) =>
    {'items': items, 'nextCursor': next};

Future<void> pump(WidgetTester t, FakeFeedRepository feed, Widget home) async {
  await t.pumpWidget(ProviderScope(
    overrides: [
      feedRepositoryProvider.overrideWithValue(feed),
      playbackRepositoryProvider.overrideWithValue(FakePlayback()),
    ],
    child: MaterialApp(home: home),
  ));
  await t.pumpAndSettle();
}

void main() {
  test('Post.fromJson lee el autor para mostrar y lo que el espectador ya hizo',
      () {
    final p = Post.fromJson(item('p1', 'Hola', locked: true));
    expect(p.authorLabel, 'Bob Rivera');
    expect(p.locked, isTrue);
    expect(p.listened, isTrue);
    final q = Post.fromJson(item('p2', 'x', name: 'cami'));
    expect(q.authorLabel, 'cami'); // sin nombre usa el usuario
    expect(Post.fromJson(postJson()).locked, isFalse); // perfiles: sin `viewer`
  });

  testWidgets(
      'Inicio: pestañas Siguiendo y Para ti con sus publicaciones y autor',
      (t) async {
    final feed = FakeFeedRepository()
      ..pages['following:-'] = [
        page([item('a', 'De alguien que sigo')])
      ]
      ..pages['discover:-'] = [
        page([item('b', 'Para descubrir', name: 'cami')])
      ];
    await pump(t, feed, const HomeScreen());
    expect(find.text('De alguien que sigo'), findsOneWidget);
    expect(find.text('Bob Rivera · @bob'), findsOneWidget);
    expect(find.text('Para descubrir'),
        findsNothing); // la otra pestaña aún no se abrió
    await t.tap(find.text('Para ti'));
    await t.pumpAndSettle();
    expect(find.text('Para descubrir'), findsOneWidget);
    expect(find.text('cami · @cami'), findsOneWidget);
  });

  testWidgets(
      'cola: tocar reproducir en una lista habilita siguiente y anterior en la que suena',
      (t) async {
    final feed = FakeFeedRepository()
      ..pages['following:-'] = [
        page([item('a', 'Primero'), item('b', 'Segundo')])
      ];
    final engines = <FakeEngine>[];
    await t.pumpWidget(ProviderScope(
      overrides: [
        feedRepositoryProvider.overrideWithValue(feed),
        playbackRepositoryProvider.overrideWithValue(FakePlayback()),
        audioEngineFactoryProvider.overrideWithValue(() {
          final e = FakeEngine();
          engines.add(e);
          return e;
        }),
      ],
      child: const MaterialApp(home: HomeScreen()),
    ));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('player-next')), findsNothing);

    await t.tap(find.byKey(const Key('player-toggle')).first);
    await t.pump();
    await t.pump();
    expect(find.byKey(const Key('player-next')), findsOneWidget);
    expect(find.byKey(const Key('player-prev')), findsNothing);

    await t.tap(find.byKey(const Key('player-next')));
    await t.pump();
    await t.pump();
    expect(engines.length, 2); // la segunda publicación abrió su reproductor
    expect(find.byKey(const Key('player-prev')), findsOneWidget);
    expect(find.byKey(const Key('player-next')), findsNothing);
  });

  testWidgets('Siguiendo vacío invita a explorar', (t) async {
    await pump(t, FakeFeedRepository(), const HomeScreen());
    expect(find.byKey(const Key('feed-empty')), findsOneWidget);
    expect(find.byKey(const Key('go-explore')), findsOneWidget);
  });

  testWidgets(
      'un OneListen ya consumido aparece bloqueado y no se puede reproducir',
      (t) async {
    final feed = FakeFeedRepository()
      ..pages['following:-'] = [
        page([item('a', 'Una vez', locked: true)])
      ];
    await pump(t, feed, const HomeScreen());
    expect(find.byIcon(Icons.lock), findsOneWidget);
    expect(find.text('Ya escuchaste este audio'), findsOneWidget);
    expect(
        t.widget<IconButton>(find.byKey(const Key('player-toggle'))).onPressed,
        isNull);
  });

  testWidgets(
      'paginación: al llegar al final pide la siguiente página con el cursor, sin repetidos',
      (t) async {
    final feed = FakeFeedRepository()
      ..pages['following:-'] = [
        page([for (var i = 0; i < 6; i++) item('p$i', 'Audio $i')], '1'),
        page([
          item('p5', 'Audio 5'),
          item('p6', 'Audio 6')
        ]), // p5 repetido a propósito
      ];
    await pump(t, feed, const HomeScreen());
    expect(feed.calls, ['following:-:-']);
    await t.dragUntilVisible(find.text('Audio 6'), find.byType(ListView).first,
        const Offset(0, -300));
    await t.pumpAndSettle();
    expect(feed.calls, contains('following:-:1'));
    expect(find.text('Audio 6'), findsOneWidget);
    expect(find.text('Audio 5'), findsOneWidget); // una sola vez
  });

  testWidgets(
      'si falla la carga de la siguiente página conserva lo mostrado y permite reintentar',
      (t) async {
    final feed = FakeFeedRepository()
      ..moreError = const ApiException('Sin conexión', code: 'NETWORK')
      ..pages['following:-'] = [
        page([for (var i = 0; i < 6; i++) item('p$i', 'Audio $i')], '1'),
        page([item('p9', 'Audio 9')]),
      ];
    await pump(t, feed, const HomeScreen());
    await t.drag(find.byType(ListView).first, const Offset(0, -2000));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('feed-more-retry')), findsOneWidget);
    expect(find.text('Audio 0'),
        findsNothing); // fuera de pantalla, pero la lista sigue ahí
    feed.moreError = null;
    await t.tap(find.byKey(const Key('feed-more-retry')));
    await t.pumpAndSettle();
    expect(find.text('Audio 9'), findsOneWidget);
  });

  testWidgets('error inicial muestra el motivo y reintentar vuelve a cargar',
      (t) async {
    final feed = FakeFeedRepository()
      ..error =
          const ApiException('Sin conexión con el servidor', code: 'NETWORK')
      ..pages['following:-'] = [
        page([item('a', 'Ya cargó')])
      ];
    await pump(t, feed, const HomeScreen());
    expect(find.byKey(const Key('feed-error')), findsOneWidget);
    feed.error = null;
    await t.tap(find.byKey(const Key('feed-retry')));
    await t.pumpAndSettle();
    expect(find.text('Ya cargó'), findsOneWidget);
  });

  testWidgets(
      'Explorar: las categorías filtran pidiendo esa categoría al servidor',
      (t) async {
    final feed = FakeFeedRepository()
      ..pages['discover:-'] = [
        page([item('a', 'De todo')])
      ]
      ..pages['discover:humor'] = [
        page([item('b', 'Chiste')])
      ];
    await pump(t, feed, const ExploreScreen());
    expect(find.text('De todo'), findsOneWidget);
    await t.tap(find.byKey(const Key('cat-humor')));
    await t.pumpAndSettle();
    expect(feed.calls, contains('discover:humor:-'));
    expect(find.text('Chiste'), findsOneWidget);
    expect(find.text('De todo'), findsNothing);
    await t.tap(find.byKey(const Key('cat-all')));
    await t.pumpAndSettle();
    expect(find.text('De todo'), findsOneWidget);
  });

  testWidgets('tocar play en una publicación del feed pide permiso al servidor',
      (t) async {
    final playback = FakePlayback()..one = false;
    final feed = FakeFeedRepository()
      ..pages['following:-'] = [
        page([item('a', 'Suena')])
      ];
    await t.pumpWidget(ProviderScope(
      overrides: [
        feedRepositoryProvider.overrideWithValue(feed),
        playbackRepositoryProvider.overrideWithValue(playback),
        audioEngineFactoryProvider.overrideWithValue(() => FakeEngine()),
      ],
      child: const MaterialApp(home: HomeScreen()),
    ));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('player-toggle')));
    await t.pump();
    expect(playback.calls, contains('play'));
  });
}

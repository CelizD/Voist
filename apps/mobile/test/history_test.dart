import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:voist/core/network/api_client.dart';
import 'package:voist/features/feed/data/feed_repository.dart';
import 'package:voist/features/feed/presentation/feed_screens.dart';
import 'package:voist/features/playback/data/announcer.dart';
import 'package:voist/features/playback/data/history_repository.dart';
import 'package:voist/features/playback/data/playback_repository_impl.dart';
import 'package:voist/features/playback/presentation/history_screen.dart';

import 'player_test.dart' show FakePlayback;
import 'support/fakes.dart';

Map<String, dynamic> entry(String id, String title,
        {bool completed = false,
        int positionMs = 0,
        bool locked = false,
        String mode = 'UNLIMITED',
        int plays = 1,
        String? name}) =>
    {
      'post': {
        'id': id,
        'title': title,
        'durationMs': 83000,
        'listenMode': mode,
        'author': {'id': 'u', 'username': 'bob', 'displayName': name},
      },
      'plays': plays,
      'positionMs': positionMs,
      'completed': completed,
      'locked': locked,
      'lastPlayedAt': DateTime.now()
          .subtract(const Duration(hours: 3))
          .toUtc()
          .toIso8601String(),
    };

class FakeHistory implements HistoryRepository {
  FakeHistory(this.items);
  List<Map<String, dynamic>> items;
  Object? error;
  int calls = 0;

  @override
  Future<List<HistoryItem>> history() async {
    calls++;
    if (error != null) throw error!;
    return [for (final i in items) HistoryItem.fromJson(i)];
  }
}

Future<void> pumpHistory(WidgetTester t, FakeHistory h) async {
  await t.pumpWidget(ProviderScope(
    overrides: [
      historyRepositoryProvider.overrideWithValue(h),
      playbackRepositoryProvider.overrideWithValue(FakePlayback()),
    ],
    child: const MaterialApp(home: HistoryScreen()),
  ));
  await t.pumpAndSettle();
}

void main() {
  group('HistoryItem', () {
    test('lee la publicación, el autor y el avance', () {
      final i = HistoryItem.fromJson(
          entry('a', 'Hola', positionMs: 45000, name: 'Bob Rivera'));
      expect(i.post.authorLabel, 'Bob Rivera');
      expect(i.post.duration, const Duration(milliseconds: 83000));
      expect(i.statusLabel, 'Te quedaste en 0:45');
    });

    test('etiquetas: completo, bloqueado y empezado', () {
      expect(HistoryItem.fromJson(entry('a', 'x', completed: true)).statusLabel,
          'Escuchado completo');
      final locked = HistoryItem.fromJson(
          entry('b', 'x', locked: true, mode: 'ONE_LISTEN', completed: true));
      expect(locked.post.locked, isTrue);
      expect(locked.post.oneListen, isTrue);
      expect(locked.statusLabel, 'OneListen · ya escuchado');
      expect(HistoryItem.fromJson(entry('c', 'x')).statusLabel, 'Empezado');
    });

    test('timeAgo', () {
      final now = DateTime(2026, 1, 20, 12);
      expect(timeAgo(now.subtract(const Duration(seconds: 10)), now: now),
          'ahora');
      expect(timeAgo(now.subtract(const Duration(minutes: 5)), now: now),
          'hace 5 min');
      expect(timeAgo(now.subtract(const Duration(hours: 3)), now: now),
          'hace 3 h');
      expect(
          timeAgo(now.subtract(const Duration(days: 2)), now: now), 'hace 2 d');
      expect(timeAgo(DateTime(2025, 3, 4), now: now), '04/03/2025');
    });
  });

  group('HistoryScreen', () {
    testWidgets('lista lo escuchado con su estado y el bloqueado sin botón',
        (t) async {
      await pumpHistory(
          t,
          FakeHistory([
            entry('a', 'Primero', completed: true, plays: 3),
            entry('b', 'Segundo',
                locked: true, mode: 'ONE_LISTEN', completed: true),
          ]));
      expect(find.text('Primero'), findsOneWidget);
      expect(find.byKey(const Key('history-status-a')), findsOneWidget);
      expect(t.widget<Text>(find.byKey(const Key('history-status-a'))).data,
          'Escuchado completo · hace 3 h · 3 veces');
      expect(t.widget<Text>(find.byKey(const Key('history-status-b'))).data,
          startsWith('OneListen · ya escuchado'));
      // El OneListen consumido no se puede volver a reproducir.
      final toggles = find.byKey(const Key('player-toggle'));
      expect(t.widget<IconButton>(toggles.at(0)).onPressed, isNotNull);
      expect(t.widget<IconButton>(toggles.at(1)).onPressed, isNull);
    });

    testWidgets('vacío invita a escuchar', (t) async {
      await pumpHistory(t, FakeHistory([]));
      expect(find.byKey(const Key('history-empty')), findsOneWidget);
    });

    testWidgets('error muestra el motivo y reintentar vuelve a pedir',
        (t) async {
      final h = FakeHistory([entry('a', 'Primero')])
        ..error = const ApiException('Sin conexión');
      await pumpHistory(t, h);
      expect(find.byKey(const Key('history-error')), findsOneWidget);
      h.error = null;
      await t.tap(find.byKey(const Key('history-retry')));
      await t.pumpAndSettle();
      expect(find.text('Primero'), findsOneWidget);
      expect(h.calls, 2);
    });
  });

  group('Inicio', () {
    Future<ProviderContainer> pumpHome(WidgetTester t) async {
      final feed = FakeFeedRepository()
        ..pages['following:-'] = [
          {'items': [], 'nextCursor': null}
        ]
        ..pages['discover:-'] = [
          {'items': [], 'nextCursor': null}
        ];
      final router = GoRouter(routes: [
        GoRoute(path: '/', builder: (_, __) => const HomeScreen()),
        GoRoute(
            path: '/history',
            builder: (_, __) => const Text('pantalla historial')),
      ]);
      late ProviderContainer c;
      await t.pumpWidget(ProviderScope(
        overrides: [
          feedRepositoryProvider.overrideWithValue(feed),
          playbackRepositoryProvider.overrideWithValue(FakePlayback()),
        ],
        child: Consumer(builder: (context, ref, _) {
          c = ProviderScope.containerOf(context);
          return MaterialApp.router(routerConfig: router);
        }),
      ));
      await t.pumpAndSettle();
      return c;
    }

    testWidgets('el botón de manos libres activa y desactiva el modo',
        (t) async {
      final c = await pumpHome(t);
      expect(c.read(handsFreeProvider), isFalse);
      await t.tap(find.byKey(const Key('hands-free-toggle')));
      await t.pump();
      expect(c.read(handsFreeProvider), isTrue);
      await t.tap(find.byKey(const Key('hands-free-toggle')));
      await t.pump();
      expect(c.read(handsFreeProvider), isFalse);
    });

    testWidgets('el botón de historial abre la pantalla', (t) async {
      await pumpHome(t);
      await t.tap(find.byKey(const Key('open-history')));
      await t.pumpAndSettle();
      expect(find.text('pantalla historial'), findsOneWidget);
    });
  });
}

import 'dart:async';

import 'package:audio_service/audio_service.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:just_audio/just_audio.dart' show ProcessingState;
import 'package:voist/core/network/api_client.dart';
import 'package:voist/features/playback/data/announcer.dart';
import 'package:voist/features/playback/data/audio_engine.dart';
import 'package:voist/features/playback/data/audio_handler.dart';
import 'package:voist/features/playback/data/playback_repository_impl.dart';
import 'package:voist/features/playback/domain/playback.dart';
import 'package:voist/features/playback/presentation/play_queue.dart';
import 'package:voist/features/playback/presentation/player_controller.dart';
import 'package:voist/features/posts/domain/post.dart';

import 'player_test.dart' show FakeEngine, FakePlayback, bus, settle;
import 'support/fakes.dart';

Post qpost(String id, {bool one = false, bool locked = false}) {
  final j = postJson();
  j['id'] = id;
  j['listenMode'] = one ? 'ONE_LISTEN' : 'UNLIMITED';
  if (locked) j['viewer'] = {'locked': true};
  return Post.fromJson(j);
}

/// Rechaza como ya consumidas las publicaciones indicadas.
class FakeAnnouncer implements Announcer {
  final spoken = <String>[];
  final log = <String>[];

  @override
  Future<void> speak(String text) async {
    spoken.add(text);
    log.add('say:$text');
  }

  @override
  Future<void> stop() async {}
}

class PickyPlayback extends FakePlayback {
  final consumed = <String>{};
  final played = <String>[];

  /// OneListen: lanzadas sin pedirlo exigen confirmación, como el servidor.
  final needConfirm = <String>{};

  @override
  Future<ListenGrant> play(String postId,
      {bool autoplay = false, bool confirmed = false}) {
    played.add(postId);
    if (autoplay && !confirmed && needConfirm.contains(postId)) {
      throw const ApiException('x',
          status: 409, code: PlaybackCodes.confirmationRequired);
    }
    if (consumed.contains(postId)) {
      throw const ApiException('x', status: 403, code: PlaybackCodes.consumed);
    }
    return super.play(postId, autoplay: autoplay, confirmed: confirmed);
  }
}

void main() {
  group('QueueState', () {
    test('candidatos en cada dirección saltan las bloqueadas', () {
      final a = qpost('a'), b = qpost('b', locked: true), c = qpost('c');
      final d = qpost('d');
      final q = PlayQueue()..set([a, b, c, d], c);
      expect(q.state.candidates(1).map((p) => p.id), ['d']);
      expect(q.state.candidates(-1).map((p) => p.id), ['a']);
      q.select(a);
      expect(q.state.hasPrevious, isFalse);
      expect(q.state.hasNext, isTrue);
    });

    test('una publicación fuera de la lista forma su propia cola', () {
      final q = PlayQueue()..set([qpost('a')], qpost('z'));
      expect(q.state.items.single.id, 'z');
      expect(q.state.hasNext, isFalse);
    });
  });

  test('buildPlaybackState suma anterior/siguiente y limita la vista compacta',
      () {
    final st = buildPlaybackState(
        playing: true,
        processing: ProcessingState.ready,
        position: Duration.zero,
        buffered: Duration.zero,
        speed: 1,
        oneListen: false,
        hasPrevious: true,
        hasNext: true);
    expect(st.controls.map((c) => c.action), [
      MediaAction.skipToPrevious,
      MediaAction.rewind,
      MediaAction.pause,
      MediaAction.fastForward,
      MediaAction.skipToNext,
    ]);
    expect(st.androidCompactActionIndices, [0, 2, 4]);

    final one = buildPlaybackState(
        playing: false,
        processing: ProcessingState.ready,
        position: Duration.zero,
        buffered: Duration.zero,
        speed: 1,
        oneListen: true,
        hasNext: true);
    expect(one.controls.map((c) => c.action),
        [MediaAction.play, MediaAction.skipToNext]);
  });

  group('Cola de reproducción', () {
    late PickyPlayback repo;
    late List<FakeEngine> engines;
    late ProviderContainer c;
    late FakeAnnouncer voice;
    final posts = [qpost('p1'), qpost('p2'), qpost('p3'), qpost('p4')];

    setUp(() {
      repo = PickyPlayback()..one = false;
      engines = [];
      voice = FakeAnnouncer();
      bus = StreamController<RemoteCommand>.broadcast();
      addTearDown(bus.close);
      c = ProviderContainer(overrides: [
        remoteCommandsProvider.overrideWithValue(bus.stream),
        announcerProvider.overrideWithValue(voice),
        playbackRepositoryProvider.overrideWithValue(repo),
        audioEngineFactoryProvider.overrideWithValue(() {
          final e = FakeEngine();
          voice.log.add('engine');
          engines.add(e);
          return e;
        }),
      ]);
      addTearDown(c.dispose);
      c.read(remoteRouterProvider);
    });

    PlayerState st(Post p) => c.read(playerControllerProvider(p));

    Future<void> startFirst() async {
      c.read(playQueueProvider.notifier).set(posts, posts[0]);
      await c.read(playerControllerProvider(posts[0]).notifier).toggle();
    }

    test('siguiente pausa la actual y reproduce la otra; anterior vuelve',
        () async {
      final subs = [
        for (final p in posts) c.listen(playerControllerProvider(p), (_, __) {})
      ];
      await startFirst();
      await c.read(playerControllerProvider(posts[0]).notifier).onNavigate!(1);
      await settle();
      expect(st(posts[0]).status, PlayerStatus.paused);
      expect(st(posts[1]).status, PlayerStatus.playing);
      expect(c.read(playQueueProvider).current!.id, 'p2');
      expect(c.read(activePostProvider), 'p2');

      await c.read(playerControllerProvider(posts[1]).notifier).onNavigate!(-1);
      await settle();
      expect(st(posts[0]).status, PlayerStatus.playing);
      expect(st(posts[1]).status, PlayerStatus.paused);
      for (final s in subs) {
        s.close();
      }
    });

    test('al terminar uno sigue el siguiente; en el último se detiene',
        () async {
      final subs = [
        for (final p in posts) c.listen(playerControllerProvider(p), (_, __) {})
      ];
      await startFirst();
      engines[0].done.add(null);
      await settle();
      expect(st(posts[0]).status, PlayerStatus.finished);
      expect(st(posts[1]).status, PlayerStatus.playing);

      // Salta hasta el último y termínalo.
      await c.read(playerControllerProvider(posts[1]).notifier).onNavigate!(1);
      await c.read(playerControllerProvider(posts[2]).notifier).onNavigate!(1);
      await settle();
      expect(st(posts[3]).status, PlayerStatus.playing);
      engines.last.done.add(null);
      await settle();
      expect(st(posts[3]).status, PlayerStatus.finished);
      expect(repo.played.where((id) => id == 'p4').length, 1);
      for (final s in subs) {
        s.close();
      }
    });

    test('se salta la que el servidor rechaza como ya escuchada', () async {
      repo.consumed.add('p2');
      final subs = [
        for (final p in posts) c.listen(playerControllerProvider(p), (_, __) {})
      ];
      await startFirst();
      await c.read(playerControllerProvider(posts[0]).notifier).onNavigate!(1);
      await settle();
      expect(st(posts[1]).status, PlayerStatus.locked);
      expect(st(posts[2]).status, PlayerStatus.playing);
      for (final s in subs) {
        s.close();
      }
    });

    test('las órdenes siguiente/anterior del sistema navegan la cola',
        () async {
      final subs = [
        for (final p in posts) c.listen(playerControllerProvider(p), (_, __) {})
      ];
      await startFirst();
      bus.add(RemoteCommand.next);
      await settle();
      expect(st(posts[1]).status, PlayerStatus.playing);
      bus.add(RemoteCommand.previous);
      await settle();
      expect(st(posts[0]).status, PlayerStatus.playing);
      for (final s in subs) {
        s.close();
      }
    });

    test('la carga informa si hay anterior/siguiente para la notificación',
        () async {
      final subs = [
        for (final p in posts) c.listen(playerControllerProvider(p), (_, __) {})
      ];
      await startFirst();
      expect(engines[0].lastMeta!.hasPrevious, isFalse);
      expect(engines[0].lastMeta!.hasNext, isTrue);
      await c.read(playerControllerProvider(posts[0]).notifier).onNavigate!(1);
      await settle();
      expect(engines[1].lastMeta!.hasPrevious, isTrue);
      expect(engines[1].lastMeta!.hasNext, isTrue);
      for (final s in subs) {
        s.close();
      }
    });

    test('una orden del sistema de otra publicación no mueve la cola',
        () async {
      final subs = [
        for (final p in posts) c.listen(playerControllerProvider(p), (_, __) {})
      ];
      await startFirst();
      c.read(playQueueProvider.notifier).set([posts[2], posts[3]], posts[2]);
      await c.read(playerControllerProvider(posts[0]).notifier).onNavigate!(1);
      await settle();
      expect(st(posts[3]).status, PlayerStatus.idle);
      for (final s in subs) {
        s.close();
      }
    });

    test('al avanzar solo, un OneListen espera confirmación y no se consume',
        () async {
      final oneShot = qpost('p2', one: true);
      final list = [posts[0], oneShot, posts[2]];
      repo.needConfirm.add('p2');
      final subs = [
        for (final p in list) c.listen(playerControllerProvider(p), (_, __) {})
      ];
      c.read(playQueueProvider.notifier).set(list, list[0]);
      await c.read(playerControllerProvider(list[0]).notifier).toggle();
      engines[0].done.add(null);
      await settle();
      final s = c.read(playerControllerProvider(oneShot));
      expect(s.status, PlayerStatus.idle);
      expect(s.message, contains('una sola escucha'));
      expect(c.read(playerControllerProvider(posts[2])).status,
          PlayerStatus.idle); // la cola se detiene ahí

      // Con una acción explícita (tocar o el botón del auricular) sí empieza.
      bus.add(RemoteCommand.play);
      await settle();
      expect(c.read(playerControllerProvider(oneShot)).status,
          PlayerStatus.playing);
      for (final x in subs) {
        x.close();
      }
    });

    test('siguiente explícito sí inicia un OneListen (la persona lo pidió)',
        () async {
      final oneShot = qpost('p2', one: true);
      final list = [posts[0], oneShot];
      repo.needConfirm.add('p2');
      final subs = [
        for (final p in list) c.listen(playerControllerProvider(p), (_, __) {})
      ];
      c.read(playQueueProvider.notifier).set(list, list[0]);
      await c.read(playerControllerProvider(list[0]).notifier).toggle();
      await c.read(playerControllerProvider(list[0]).notifier).onNavigate!(1);
      await settle();
      expect(c.read(playerControllerProvider(oneShot)).status,
          PlayerStatus.playing);
      for (final x in subs) {
        x.close();
      }
    });

    group('manos libres', () {
      setUp(() => c.read(handsFreeProvider.notifier).state = true);

      test('dice autor y título antes de reproducir y sigue la lista solo',
          () async {
        final subs = [
          for (final p in posts)
            c.listen(playerControllerProvider(p), (_, __) {})
        ];
        await startFirst();
        engines[0].done.add(null);
        await settle();
        expect(voice.spoken.single, startsWith('De bob: '));
        // El aviso se dice antes de abrir el reproductor del siguiente audio.
        expect(voice.log.indexOf('engine', 1) > voice.log.indexOf(voice.log[1]),
            isTrue);
        expect(st(posts[1]).status, PlayerStatus.playing);
        for (final x in subs) {
          x.close();
        }
      });

      test('al terminar la lista lo dice y se detiene', () async {
        final subs = [
          for (final p in posts)
            c.listen(playerControllerProvider(p), (_, __) {})
        ];
        c.read(playQueueProvider.notifier).set(posts, posts[3]);
        await c.read(playerControllerProvider(posts[3]).notifier).toggle();
        engines.last.done.add(null);
        await settle();
        expect(voice.spoken, ['Fin de la lista']);
        for (final x in subs) {
          x.close();
        }
      });

      test('siguiente pausa lo que suena antes de hablar', () async {
        final subs = [
          for (final p in posts)
            c.listen(playerControllerProvider(p), (_, __) {})
        ];
        await startFirst();
        bus.add(RemoteCommand.next);
        await settle();
        expect(st(posts[0]).status, PlayerStatus.paused);
        expect(voice.spoken, hasLength(1));
        expect(st(posts[1]).status, PlayerStatus.playing);
        for (final x in subs) {
          x.close();
        }
      });

      test('un OneListen lanzado solo se anuncia y pide pulsar reproducir',
          () async {
        final oneShot = qpost('p2', one: true);
        final list = [posts[0], oneShot];
        repo.needConfirm.add('p2');
        final subs = [
          for (final p in list)
            c.listen(playerControllerProvider(p), (_, __) {})
        ];
        c.read(playQueueProvider.notifier).set(list, list[0]);
        await c.read(playerControllerProvider(list[0]).notifier).toggle();
        engines[0].done.add(null);
        await settle();
        expect(voice.spoken.last, contains('Pulsa reproducir'));
        expect(c.read(playerControllerProvider(oneShot)).status,
            PlayerStatus.idle);
        for (final x in subs) {
          x.close();
        }
      });
    });
  });
}

import 'package:audio_service/audio_service.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:just_audio/just_audio.dart' show ProcessingState;
import 'package:voist/core/network/api_client.dart';
import 'package:voist/features/playback/data/audio_engine.dart';
import 'package:voist/features/playback/data/audio_handler.dart';
import 'package:voist/features/playback/data/playback_repository_impl.dart';
import 'package:voist/features/playback/domain/playback.dart';
import 'package:voist/features/playback/presentation/play_queue.dart';
import 'package:voist/features/playback/presentation/player_controller.dart';
import 'package:voist/features/posts/domain/post.dart';

import 'player_test.dart' show FakeEngine, FakePlayback, settle;
import 'support/fakes.dart';

Post qpost(String id, {bool one = false, bool locked = false}) {
  final j = postJson();
  j['id'] = id;
  j['listenMode'] = one ? 'ONE_LISTEN' : 'UNLIMITED';
  if (locked) j['viewer'] = {'locked': true};
  return Post.fromJson(j);
}

/// Rechaza como ya consumidas las publicaciones indicadas.
class PickyPlayback extends FakePlayback {
  final consumed = <String>{};
  final played = <String>[];

  @override
  Future<ListenGrant> play(String postId,
      {bool autoplay = false, bool confirmed = false}) {
    played.add(postId);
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
    final posts = [qpost('p1'), qpost('p2'), qpost('p3'), qpost('p4')];

    setUp(() {
      repo = PickyPlayback()..one = false;
      engines = [];
      c = ProviderContainer(overrides: [
        playbackRepositoryProvider.overrideWithValue(repo),
        audioEngineFactoryProvider.overrideWithValue(() {
          final e = FakeEngine();
          engines.add(e);
          return e;
        }),
      ]);
      addTearDown(c.dispose);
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
      engines[0].rem.add(RemoteCommand.next);
      await settle();
      expect(st(posts[1]).status, PlayerStatus.playing);
      engines[1].rem.add(RemoteCommand.previous);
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
  });
}

import 'dart:async';

import 'package:audio_service/audio_service.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:just_audio/just_audio.dart' show ProcessingState;
import 'package:material_ui/material_ui.dart';
import 'package:voist/core/network/api_client.dart';
import 'package:voist/features/playback/data/audio_engine.dart';
import 'package:voist/features/playback/data/audio_handler.dart';
import 'package:voist/features/playback/data/playback_repository_impl.dart';
import 'package:voist/features/playback/domain/playback.dart';
import 'package:voist/features/playback/presentation/play_queue.dart';
import 'package:voist/features/playback/presentation/player_controller.dart';
import 'package:voist/features/playback/presentation/post_player.dart';
import 'package:voist/features/posts/domain/post.dart';

import 'support/fakes.dart';

class FakeEngine implements AudioEngine {
  final loaded = <String>[];
  int plays = 0;
  int pauses = 0;
  double speed = 1;
  Duration? lastSeek;
  final pos = StreamController<Duration>.broadcast();
  final done = StreamController<void>.broadcast();
  final stop = StreamController<void>.broadcast();
  final err = StreamController<Object>.broadcast();
  bool disposed = false;
  AudioMeta? lastMeta;
  @override
  Future<void> load(String url, {AudioMeta? meta}) async {
    loaded.add(url);
    lastMeta = meta;
  }

  @override
  Future<void> play() async => plays++;
  @override
  Future<void> pause() async => pauses++;
  @override
  Future<void> seek(Duration p) async => lastSeek = p;
  @override
  Future<void> setSpeed(double s) async => speed = s;
  @override
  Stream<bool> get playing => const Stream.empty();
  @override
  Stream<Duration> get position => pos.stream;
  @override
  Stream<void> get completed => done.stream;
  @override
  Stream<void> get interrupted => stop.stream;
  @override
  Stream<Object> get errors => err.stream;
  @override
  Future<void> dispose() async => disposed = true;
}

class FakePlayback implements PlaybackRepository {
  Object? playError;
  Object? beatError;
  bool finishOk = true;
  Duration beat = const Duration(milliseconds: 20);
  int positionMs = 0;
  bool one = true;
  final calls = <String>[];

  @override
  Future<ListenGrant> play(String postId,
      {bool autoplay = false, bool confirmed = false}) async {
    calls.add('play');
    if (playError != null) throw playError!;
    return ListenGrant(
      oneListen: one,
      durationMs: 83000,
      url:
          one ? 'http://api/v1/playback/s1/index.m3u8?t=x' : 'https://s3/a.m4a',
      sessionId: one ? 's1' : null,
      positionMs: positionMs,
      heartbeat: beat,
    );
  }

  @override
  Future<void> heartbeat(String sessionId, int positionMs) async {
    calls.add('heartbeat:$positionMs');
    if (beatError != null) throw beatError!;
  }

  @override
  Future<void> pause(String sessionId) async => calls.add('pause');

  @override
  Future<bool> finish(String sessionId) async {
    calls.add('finish');
    return finishOk;
  }
}

Post post({bool one = true}) {
  final j = postJson();
  j['listenMode'] = one ? 'ONE_LISTEN' : 'UNLIMITED';
  return Post.fromJson(j);
}

Future<void> settle() => Future<void>.delayed(const Duration(milliseconds: 5));

/// Órdenes del sistema simuladas (notificación, bloqueo, auriculares).
late StreamController<RemoteCommand> bus;

ProviderContainer make(FakePlayback repo, FakeEngine engine) {
  bus = StreamController<RemoteCommand>.broadcast();
  addTearDown(bus.close);
  final c = ProviderContainer(overrides: [
    remoteCommandsProvider.overrideWithValue(bus.stream),
    playbackRepositoryProvider.overrideWithValue(repo),
    audioEngineFactoryProvider.overrideWithValue(() => engine),
  ]);
  addTearDown(c.dispose);
  c.read(remoteRouterProvider);
  return c;
}

void main() {
  group('ListenGrant / errores', () {
    test('la lista HLS relativa se resuelve contra el origen de la API', () {
      final g = ListenGrant.fromJson({
        'mode': 'ONE_LISTEN',
        'durationMs': 1000,
        'sessionId': 's',
        'positionMs': 4000,
        'playlistUrl': '/v1/playback/s/index.m3u8?t=abc',
        'heartbeatEverySeconds': 10,
      }, 'http://10.0.2.2:3000/v1');
      expect(g.url, 'http://10.0.2.2:3000/v1/playback/s/index.m3u8?t=abc');
      expect(g.oneListen, isTrue);
      expect(g.positionMs, 4000);
    });

    test('la URL firmada del modo ilimitado se usa tal cual', () {
      final g = ListenGrant.fromJson(
          {'mode': 'UNLIMITED', 'durationMs': 1, 'url': 'https://s3/x?sig=1'},
          'http://h/v1');
      expect(g.url, 'https://s3/x?sig=1');
      expect(g.oneListen, isFalse);
    });

    test('toApiException prefiere el `code` estable del servidor', () {
      final e = toApiException(DioException(
        requestOptions: RequestOptions(path: '/x'),
        response: Response(
          requestOptions: RequestOptions(path: '/x'),
          statusCode: 403,
          data: {
            'code': 'ONE_LISTEN_CONSUMED',
            'message': 'Ya escuchaste este audio'
          },
        ),
      ));
      expect(e.code, PlaybackCodes.consumed);
      expect(e.message, 'Ya escuchaste este audio');
    });
  });

  group('Segundo plano', () {
    test('buildPlaybackState: OneListen solo expone reproducir/pausar', () {
      final st = buildPlaybackState(
          playing: true,
          processing: ProcessingState.ready,
          position: const Duration(seconds: 3),
          buffered: Duration.zero,
          speed: 1,
          oneListen: true);
      expect(st.controls.map((c) => c.action), [MediaAction.pause]);
      expect(st.systemActions, isEmpty); // ni buscar ni saltar desde el sistema
      expect(st.playing, isTrue);
      expect(st.processingState, AudioProcessingState.ready);
    });

    test('buildPlaybackState: ilimitado añade ±10 s y refleja la pausa', () {
      final st = buildPlaybackState(
          playing: false,
          processing: ProcessingState.buffering,
          position: Duration.zero,
          buffered: Duration.zero,
          speed: 1.5,
          oneListen: false);
      expect(st.controls.map((c) => c.action),
          [MediaAction.rewind, MediaAction.play, MediaAction.fastForward]);
      expect(st.processingState, AudioProcessingState.buffering);
      expect(st.speed, 1.5);
    });

    test('la carga publica título, autor y duración (nada en OneListen)',
        () async {
      final repo = FakePlayback()..one = false;
      final eng = FakeEngine();
      final p = post(one: false);
      final c = make(repo, eng);
      c.listen(playerControllerProvider(p), (_, __) {});
      await c.read(playerControllerProvider(p).notifier).toggle();
      expect(eng.lastMeta!.id, p.id);
      expect(eng.lastMeta!.artist, p.authorLabel);
      expect(eng.lastMeta!.duration, p.duration);
      expect(eng.lastMeta!.oneListen, isFalse);

      final repo2 = FakePlayback();
      final eng2 = FakeEngine();
      final p2 = post();
      final c2 = make(repo2, eng2);
      c2.listen(playerControllerProvider(p2), (_, __) {});
      await c2.read(playerControllerProvider(p2).notifier).toggle();
      expect(eng2.lastMeta!.duration, isNull);
      expect(eng2.lastMeta!.oneListen, isTrue);
    });

    test(
        'órdenes del sistema: pausa, continuar y saltos pasan por el controlador',
        () async {
      final repo = FakePlayback()..one = false;
      final eng = FakeEngine();
      final p = post(one: false);
      final c = make(repo, eng);
      final sub = c.listen(playerControllerProvider(p), (_, __) {});
      c.read(playQueueProvider.notifier).set([p], p);
      await c.read(playerControllerProvider(p).notifier).toggle();

      eng.pos.add(const Duration(seconds: 30));
      await settle();
      bus.add(RemoteCommand.forward);
      await settle();
      expect(eng.lastSeek, const Duration(seconds: 40));
      bus.add(RemoteCommand.rewind);
      await settle();
      expect(eng.lastSeek, const Duration(seconds: 30));

      bus.add(RemoteCommand.pause);
      await settle();
      expect(sub.read().status, PlayerStatus.paused);
      bus.add(RemoteCommand.play);
      await settle();
      expect(sub.read().status, PlayerStatus.playing);
    });

    test(
        'OneListen: pausar desde la notificación avisa al servidor y continuar vuelve a pedir permiso',
        () async {
      final repo = FakePlayback();
      final eng = FakeEngine();
      final p = post();
      final c = make(repo, eng);
      final sub = c.listen(playerControllerProvider(p), (_, __) {});
      c.read(playQueueProvider.notifier).set([p], p);
      await c.read(playerControllerProvider(p).notifier).toggle();

      bus.add(RemoteCommand.pause);
      await settle();
      expect(sub.read().status, PlayerStatus.paused);
      expect(repo.calls, contains('pause'));

      bus.add(RemoteCommand.forward); // no hay saltos en OneListen
      await settle();
      expect(eng.lastSeek, isNull);

      bus.add(RemoteCommand.play);
      await settle();
      expect(sub.read().status, PlayerStatus.playing);
      expect(repo.calls.where((x) => x == 'play').length, 2);
    });

    test(
        'mientras suena el controlador sigue vivo sin nadie mirándolo; en pausa se libera',
        () async {
      final repo = FakePlayback()..one = false;
      final eng = FakeEngine();
      final p = post(one: false);
      final c = make(repo, eng);
      final sub = c.listen(playerControllerProvider(p), (_, __) {});
      await c.read(playerControllerProvider(p).notifier).toggle();
      sub.close(); // se sale de la pantalla
      await settle();
      expect(eng.disposed, isFalse);
      expect(c.read(playerControllerProvider(p)).status, PlayerStatus.playing);

      await c.read(playerControllerProvider(p).notifier).pause();
      await settle();
      await settle();
      expect(eng.disposed, isTrue);
    });
  });

  group('PlayerController', () {
    test('ilimitado: reproduce, cambia la velocidad, salta y termina',
        () async {
      final repo = FakePlayback()..one = false;
      final eng = FakeEngine();
      final p = post(one: false);
      final c = make(repo, eng);
      final sub = c.listen(playerControllerProvider(p), (_, __) {});
      final ctrl = c.read(playerControllerProvider(p).notifier);

      await ctrl.toggle();
      expect(sub.read().status, PlayerStatus.playing);
      expect(eng.loaded.single, 'https://s3/a.m4a');
      expect(repo.calls, ['play']); // sin latidos ni sesión

      await ctrl.cycleSpeed();
      expect(sub.read().speed, 1.25);
      expect(eng.speed, 1.25);
      eng.pos.add(const Duration(seconds: 30));
      await settle();
      await ctrl.skip(10);
      expect(eng.lastSeek, const Duration(seconds: 40));
      await ctrl.skip(-100);
      expect(eng.lastSeek, Duration.zero);

      // Pausar y continuar no vuelve a pedir permiso.
      await ctrl.toggle();
      expect(sub.read().status, PlayerStatus.paused);
      await ctrl.toggle();
      expect(sub.read().status, PlayerStatus.playing);
      expect(repo.calls.where((x) => x == 'play').length, 1);

      eng.done.add(null);
      await settle();
      expect(sub.read().status, PlayerStatus.finished);
    });

    test(
        'OneListen: latidos con la posición, sin velocidad ni saltos; pausa y continuación sobre la misma sesión',
        () async {
      final repo = FakePlayback()..positionMs = 5000;
      final eng = FakeEngine();
      final p = post();
      final c = make(repo, eng);
      final sub = c.listen(playerControllerProvider(p), (_, __) {});
      final ctrl = c.read(playerControllerProvider(p).notifier);

      await ctrl.toggle();
      expect(sub.read().status, PlayerStatus.playing);
      expect(eng.loaded.single, contains('index.m3u8'));
      eng.pos.add(const Duration(seconds: 2));
      await settle();
      expect(
          sub.read().position,
          const Duration(
              seconds: 7)); // base del servidor + posición de la lista
      await Future<void>.delayed(const Duration(milliseconds: 60));
      expect(repo.calls.any((x) => x == 'heartbeat:7000'), isTrue);

      await ctrl.cycleSpeed();
      await ctrl.skip(10);
      expect(sub.read().speed, 1.0);
      expect(eng.lastSeek, isNull);

      await ctrl.toggle(); // pausar
      expect(sub.read().status, PlayerStatus.paused);
      expect(repo.calls, contains('pause'));
      final beatsBefore =
          repo.calls.where((x) => x.startsWith('heartbeat')).length;
      await Future<void>.delayed(const Duration(milliseconds: 60));
      expect(repo.calls.where((x) => x.startsWith('heartbeat')).length,
          beatsBefore); // en pausa no hay latidos

      await ctrl
          .toggle(); // continuar: vuelve a pedir permiso (misma sesión, credencial nueva)
      expect(repo.calls.where((x) => x == 'play').length, 2);
      expect(eng.loaded.length, 2);
      expect(sub.read().status, PlayerStatus.playing);
    });

    test(
        'OneListen: al terminar avisa, queda bloqueado y el botón ya no reproduce',
        () async {
      final repo = FakePlayback();
      final eng = FakeEngine();
      final p = post();
      final c = make(repo, eng);
      final sub = c.listen(playerControllerProvider(p), (_, __) {});
      final ctrl = c.read(playerControllerProvider(p).notifier);
      await ctrl.toggle();
      eng.done.add(null);
      await settle();
      expect(repo.calls, contains('finish'));
      expect(sub.read().status, PlayerStatus.locked);
      repo.calls.clear();
      await ctrl.toggle();
      expect(repo.calls, isEmpty);
    });

    test(
        'permiso denegado: consumido/caducado → bloqueado; otro dispositivo y red → error con mensaje',
        () async {
      final eng = FakeEngine();
      final p = post();
      for (final (err, status, text) in [
        (
          const ApiException('x', status: 403, code: PlaybackCodes.consumed),
          PlayerStatus.locked,
          'Ya escuchaste'
        ),
        (
          const ApiException('x', status: 403, code: PlaybackCodes.expired),
          PlayerStatus.locked,
          'Ya escuchaste'
        ),
        (
          const ApiException('x', status: 409, code: PlaybackCodes.otherDevice),
          PlayerStatus.error,
          'otro dispositivo'
        ),
        (
          const ApiException('Sin conexión con el servidor', code: 'NETWORK'),
          PlayerStatus.error,
          'Sin conexión'
        ),
      ]) {
        final repo = FakePlayback()..playError = err;
        final c = make(repo, eng);
        final sub = c.listen(playerControllerProvider(p), (_, __) {});
        await c.read(playerControllerProvider(p).notifier).toggle();
        expect(sub.read().status, status);
        expect(sub.read().message, contains(text));
        expect(eng.loaded, isEmpty); // sin permiso no se carga ningún audio
      }
    });

    test('corte de red o llamada: queda en pausa lista para continuar',
        () async {
      final repo = FakePlayback();
      final eng = FakeEngine();
      final p = post();
      final c = make(repo, eng);
      final sub = c.listen(playerControllerProvider(p), (_, __) {});
      final ctrl = c.read(playerControllerProvider(p).notifier);
      await ctrl.toggle();
      eng.err.add(Exception('network'));
      await settle();
      expect(sub.read().status, PlayerStatus.paused);
      expect(sub.read().message, contains('Conexión perdida'));
      await ctrl.toggle();
      expect(sub.read().status, PlayerStatus.playing);

      eng.stop.add(null); // auricular desconectado / llamada
      await settle();
      expect(sub.read().status, PlayerStatus.paused);
      expect(repo.calls, contains('pause'));
    });

    test(
        'si el latido revela que el servidor cerró la sesión, se detiene el audio',
        () async {
      final repo = FakePlayback()
        ..beatError =
            const ApiException('x', status: 403, code: PlaybackCodes.expired);
      final eng = FakeEngine();
      final p = post();
      final c = make(repo, eng);
      final sub = c.listen(playerControllerProvider(p), (_, __) {});
      await c.read(playerControllerProvider(p).notifier).toggle();
      await Future<void>.delayed(const Duration(milliseconds: 60));
      expect(sub.read().status, PlayerStatus.locked);
      expect(eng.pauses, greaterThan(0));
    });

    test('un fallo de red en un latido no corta la escucha', () async {
      final repo = FakePlayback()
        ..beatError = const ApiException('Sin conexión', code: 'NETWORK');
      final eng = FakeEngine();
      final p = post();
      final c = make(repo, eng);
      final sub = c.listen(playerControllerProvider(p), (_, __) {});
      await c.read(playerControllerProvider(p).notifier).toggle();
      await Future<void>.delayed(const Duration(milliseconds: 60));
      expect(sub.read().status, PlayerStatus.playing);
    });

    test('una sola publicación suena a la vez', () async {
      final repo = FakePlayback()..one = false;
      final e1 = FakeEngine();
      final c = make(repo, e1);
      final a = post(one: false);
      final j = postJson(id: 'p2')..['listenMode'] = 'UNLIMITED';
      final b = Post.fromJson(j);
      final sa = c.listen(playerControllerProvider(a), (_, __) {});
      final sb = c.listen(playerControllerProvider(b), (_, __) {});
      await c.read(playerControllerProvider(a).notifier).toggle();
      expect(sa.read().status, PlayerStatus.playing);
      await c.read(playerControllerProvider(b).notifier).toggle();
      await settle();
      expect(sb.read().status, PlayerStatus.playing);
      expect(sa.read().status, PlayerStatus.paused);
    });

    test('no abre ningún reproductor hasta el primer toque', () async {
      var created = 0;
      final c = ProviderContainer(overrides: [
        playbackRepositoryProvider.overrideWithValue(FakePlayback()),
        audioEngineFactoryProvider.overrideWithValue(() {
          created++;
          return FakeEngine();
        }),
      ]);
      addTearDown(c.dispose);
      c.listen(playerControllerProvider(post()), (_, __) {});
      expect(created, 0);
    });
  });

  group('PostPlayer (widget)', () {
    Future<(FakePlayback, FakeEngine)> pump(WidgetTester t, Post p) async {
      final repo = FakePlayback()..one = p.oneListen;
      final eng = FakeEngine();
      await t.pumpWidget(ProviderScope(
        overrides: [
          playbackRepositoryProvider.overrideWithValue(repo),
          audioEngineFactoryProvider.overrideWithValue(() => eng),
        ],
        child: MaterialApp(home: Scaffold(body: PostPlayer(post: p))),
      ));
      return (repo, eng);
    }

    testWidgets('ilimitado: muestra velocidad y saltos; tocar reproduce',
        (t) async {
      final (repo, _) = await pump(t, post(one: false));
      expect(find.byKey(const Key('player-speed')), findsOneWidget);
      expect(find.byKey(const Key('player-forward')), findsOneWidget);
      await t.tap(find.byKey(const Key('player-toggle')));
      await t.pump();
      await t.pump();
      expect(repo.calls, contains('play'));
      expect(find.byIcon(Icons.pause_circle_filled), findsOneWidget);
    });

    testWidgets(
        'OneListen: sin velocidad ni saltos; consumido deshabilita el botón',
        (t) async {
      final (repo, eng) = await pump(t, post());
      expect(find.byKey(const Key('player-speed')), findsNothing);
      expect(find.byKey(const Key('player-forward')), findsNothing);
      await t.tap(find.byKey(const Key('player-toggle')));
      await t.pump();
      await t.pump();
      eng.done.add(null);
      await t.pump();
      await t.pump();
      expect(find.byIcon(Icons.lock), findsOneWidget);
      expect(find.text('Escuchado'), findsOneWidget);
      final btn = t.widget<IconButton>(find.byKey(const Key('player-toggle')));
      expect(btn.onPressed, isNull);
      expect(repo.calls, contains('finish'));
    });

    testWidgets('permiso denegado muestra el motivo', (t) async {
      final (repo, _) = await pump(t, post());
      repo.playError =
          const ApiException('x', status: 403, code: PlaybackCodes.consumed);
      await t.tap(find.byKey(const Key('player-toggle')));
      await t.pump();
      await t.pump();
      expect(find.byKey(const Key('player-message')), findsOneWidget);
      expect(find.text('Ya escuchaste este audio'), findsOneWidget);
    });
  });
}

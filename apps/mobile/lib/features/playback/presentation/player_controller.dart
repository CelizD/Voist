import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../posts/domain/post.dart';
import '../data/audio_engine.dart';
import '../data/audio_handler.dart';
import '../data/playback_repository_impl.dart';
import '../domain/playback.dart';
import '../data/announcer.dart';
import 'play_queue.dart';

enum PlayerStatus { idle, loading, playing, paused, finished, locked, error }

class PlayerState {
  const PlayerState({
    this.status = PlayerStatus.idle,
    this.position = Duration.zero,
    this.speed = 1.0,
    this.message,
  });

  final PlayerStatus status;
  final Duration position;
  final double speed;
  final String? message;

  bool get isPlaying => status == PlayerStatus.playing;

  PlayerState copyWith(
          {PlayerStatus? status,
          Duration? position,
          double? speed,
          String? message,
          bool clearMessage = false}) =>
      PlayerState(
        status: status ?? this.status,
        position: position ?? this.position,
        speed: speed ?? this.speed,
        message: clearMessage ? null : (message ?? this.message),
      );
}

const speeds = [1.0, 1.25, 1.5, 2.0];

/// Reproductor de una publicación. La API decide los permisos; aquí solo se obedece:
/// - ilimitado: URL firmada, con velocidad;
/// - OneListen: lista HLS temporal, sin buscar ni cambiar la velocidad, latidos periódicos y
///   pausa/continuación sobre la misma sesión.
class PlayerController extends StateNotifier<PlayerState> {
  PlayerController(this._post, this._repo, this._engineFactory,
      {this.onStart, this.onNavigate, this.onCompleted, this.neighbors})
      : super(_post.locked
            ? const PlayerState(
                status: PlayerStatus.locked,
                message: 'Ya escuchaste este audio')
            : const PlayerState());

  final Post _post;
  final PlaybackRepository _repo;
  final AudioEngine Function() _engineFactory;

  /// Avisa que esta publicación empezó a sonar (para pausar las demás).
  final void Function()? onStart;

  /// Pide pasar a la publicación anterior (-1) o siguiente (1) de la cola.
  final Future<void> Function(int direction)? onNavigate;

  /// Terminó de oírse: la cola sigue con la siguiente.
  final Future<void> Function()? onCompleted;

  /// Si hay publicación antes/después en la cola (para los botones del sistema).
  final ({bool previous, bool next}) Function()? neighbors;
  AudioEngine? _engineOrNull;

  /// El motor de audio se crea al primer toque: una lista con muchas publicaciones no abre reproductores.
  AudioEngine get _engine => _engineOrNull ??= _bind(_engineFactory());

  AudioEngine _bind(AudioEngine e) {
    _subs
      ..add(e.position.listen(_onPosition))
      ..add(e.completed.listen((_) => _onCompleted()))
      ..add(e.interrupted.listen((_) => pause()))
      ..add(e.errors.listen((_) => _onEngineError()));
    return e;
  }

  final _subs = <StreamSubscription<Object?>>[];
  Timer? _beat;
  ListenGrant? _grant;
  Duration _base = Duration
      .zero; // posición del servidor al cargar (la lista HLS empieza ahí)
  bool _busy = false;

  Duration get _total => _post.duration;

  AudioMeta get _meta => AudioMeta(
        id: _post.id,
        title: (_post.title?.isNotEmpty ?? false)
            ? _post.title!
            : 'Audio de ${_post.authorLabel}',
        artist: _post.authorLabel,
        duration: _post.oneListen ? null : _post.duration,
        oneListen: _post.oneListen,
        hasPrevious: neighbors?.call().previous ?? false,
        hasNext: neighbors?.call().next ?? false,
      );

  /// Órdenes desde la notificación, la pantalla de bloqueo o los auriculares. Pasan por aquí
  /// y no directo al reproductor: continuar un OneListen vuelve a pedir permiso al servidor.
  Future<void> onRemote(RemoteCommand c) async {
    switch (c) {
      case RemoteCommand.play:
        if (state.status == PlayerStatus.paused ||
            state.status == PlayerStatus.idle ||
            state.status == PlayerStatus.error) {
          await toggle();
        }
      case RemoteCommand.pause:
        await pause();
      case RemoteCommand.rewind:
        await skip(-skipStep);
      case RemoteCommand.forward:
        await skip(skipStep);
      case RemoteCommand.previous:
        await onNavigate?.call(-1);
      case RemoteCommand.next:
        await onNavigate?.call(1);
    }
  }

  void _onPosition(Duration p) {
    if (state.status != PlayerStatus.playing) return;
    final pos = _base + p;
    state = state.copyWith(position: pos > _total ? _total : pos);
  }

  /// Toca el botón principal: iniciar, pausar o continuar.
  Future<void> toggle() async {
    if (_busy) return;
    switch (state.status) {
      case PlayerStatus.playing:
        await pause();
      case PlayerStatus.loading || PlayerStatus.locked || PlayerStatus.finished:
        break;
      case PlayerStatus.idle || PlayerStatus.paused || PlayerStatus.error:
        await _start();
    }
  }

  /// Empieza desde el principio (cola anterior/siguiente). Un OneListen en pausa pide de
  /// nuevo permiso y continúa su sesión; uno ya consumido queda bloqueado.
  /// [autoplay]: lo inicia la cola sola, sin que la persona lo pidiera; un OneListen entonces
  /// espera confirmación (queda en `idle` con un aviso). Devuelve el estado resultante.
  Future<PlayerStatus> playFresh({bool autoplay = false}) async {
    if (_busy) return state.status;
    switch (state.status) {
      case PlayerStatus.playing || PlayerStatus.loading || PlayerStatus.locked:
        return state.status;
      case PlayerStatus.idle ||
            PlayerStatus.paused ||
            PlayerStatus.error ||
            PlayerStatus.finished:
        _grant = null;
        state =
            state.copyWith(status: PlayerStatus.idle, position: Duration.zero);
        await _start(autoplay: autoplay);
        return state.status;
    }
  }

  Future<void> _start({bool autoplay = false}) async {
    _busy = true;
    final resumingLocal = state.status == PlayerStatus.paused &&
        _grant != null &&
        !_grant!.oneListen;
    state = state.copyWith(status: PlayerStatus.loading, clearMessage: true);
    onStart?.call();
    try {
      if (resumingLocal) {
        await _engine.play();
      } else {
        // Para OneListen siempre se pide permiso de nuevo: devuelve la misma sesión con credencial fresca.
        final grant = await _repo.play(_post.id, autoplay: autoplay);
        _grant = grant;
        _base = Duration(milliseconds: grant.positionMs);
        await _engine.load(grant.url, meta: _meta);
        if (!grant.oneListen) await _engine.setSpeed(state.speed);
        await _engine.play();
        if (grant.oneListen) _startBeat(grant);
      }
      state = state.copyWith(status: PlayerStatus.playing);
    } catch (e) {
      _fail(toApiException(e));
    } finally {
      _busy = false;
    }
  }

  void _fail(ApiException e) {
    _beat?.cancel();
    switch (e.code) {
      case PlaybackCodes.consumed || PlaybackCodes.expired:
        state = state.copyWith(
            status: PlayerStatus.locked, message: 'Ya escuchaste este audio');
      case PlaybackCodes.confirmationRequired:
        // Un OneListen no empieza solo: queda listo a la espera de que la persona lo pida.
        state = state.copyWith(
            status: PlayerStatus.idle,
            message: 'Es de una sola escucha: toca para escucharlo');
      case PlaybackCodes.otherDevice:
        state = state.copyWith(
            status: PlayerStatus.error,
            message: 'Se está escuchando en otro dispositivo');
      case PlaybackCodes.notStreamable:
        state = state.copyWith(
            status: PlayerStatus.error,
            message: 'Este audio aún no está disponible');
      default:
        state = state.copyWith(
            status: PlayerStatus.error,
            message:
                e.isNetwork ? 'Sin conexión. Toca para continuar' : e.message);
    }
  }

  void _startBeat(ListenGrant g) {
    _beat?.cancel();
    final id = g.sessionId!;
    _beat = Timer.periodic(g.heartbeat, (_) async {
      if (state.status != PlayerStatus.playing) return;
      try {
        await _repo.heartbeat(id, state.position.inMilliseconds);
      } catch (e) {
        final err = toApiException(e);
        // Si el servidor ya no la da por activa, se detiene: nunca se sigue sin permiso.
        if (!err.isNetwork) {
          await _engine.pause();
          _fail(err);
        }
      }
    });
  }

  Future<void> pause() async {
    if (state.status != PlayerStatus.playing) return;
    state = state.copyWith(status: PlayerStatus.paused);
    _beat?.cancel();
    await _engine.pause();
    final g = _grant;
    if (g != null && g.oneListen) {
      try {
        await _repo.pause(g.sessionId!);
      } catch (_) {
        // Sin red: el servidor la pausará solo al dejar de recibir latidos.
      }
    }
  }

  Future<void> _onCompleted() async {
    _beat?.cancel();
    final g = _grant;
    if (g == null) return;
    if (!g.oneListen) {
      state = state.copyWith(status: PlayerStatus.finished, position: _total);
      await onCompleted?.call();
      return;
    }
    try {
      await _repo.finish(g.sessionId!);
    } catch (_) {
      // El servidor la consume por sí mismo al cubrir la duración.
    }
    state = state.copyWith(
        status: PlayerStatus.locked, position: _total, message: 'Escuchado');
    await onCompleted?.call();
  }

  /// Corte de red a mitad: se queda en pausa lista para continuar dentro de la ventana de la sesión.
  Future<void> _onEngineError() async {
    if (state.status != PlayerStatus.playing) return;
    _beat?.cancel();
    await _engine.pause();
    state = state.copyWith(
        status: PlayerStatus.paused,
        message: 'Conexión perdida. Toca para continuar');
    // Un OneListen se vuelve a pedir en el próximo toque; un ilimitado se vuelve a cargar igual.
    _grant = null;
  }

  Future<void> cycleSpeed() async {
    if (_post.oneListen) return; // OneListen se oye a ritmo real
    final next = speeds[(speeds.indexOf(state.speed) + 1) % speeds.length];
    state = state.copyWith(speed: next);
    if (_grant != null) await _engine.setSpeed(next);
  }

  /// Saltar ±segundos (solo audios ilimitados).
  Future<void> skip(int seconds) async {
    if (_post.oneListen || _grant == null) return;
    var t = state.position + Duration(seconds: seconds);
    if (t < Duration.zero) t = Duration.zero;
    if (t > _total) t = _total;
    state = state.copyWith(position: t);
    await _engine.seek(t);
  }

  @override
  void dispose() {
    _beat?.cancel();
    for (final s in _subs) {
      s.cancel();
    }
    final g = _grant;
    if (state.status == PlayerStatus.playing && g != null && g.oneListen) {
      // Salir de la pantalla equivale a pausar: la sesión queda reservada, pero sin contar tiempo.
      unawaited(_repo.pause(g.sessionId!).catchError((Object _) {}));
    }
    unawaited(_engineOrNull?.dispose());
    super.dispose();
  }
}

final activePostProvider = StateProvider<String?>((ref) => null);

/// Mueve la reproducción por la cola. Vive a nivel de la app (no del reproductor de una
/// publicación) porque el reproductor que lo pide se libera al terminar.
class QueueNavigator {
  QueueNavigator(this._ref);

  final Ref _ref;
  bool _busy = false;

  /// Pasa de [from] a la publicación anterior (-1) o siguiente (1). [auto]: la cola avanza
  /// sola al terminar un audio. Se saltan las bloqueadas y las que fallan. En manos libres
  /// se pausa el audio actual y se dice el siguiente antes de reproducirlo.
  Future<void> go(Post from, int direction, {bool auto = false}) async {
    if (_busy) return;
    final queue = _ref.read(playQueueProvider);
    if (queue.current?.id != from.id) return;
    final handsFree = _ref.read(handsFreeProvider);
    final voice = _ref.read(announcerProvider);
    final candidates = queue.candidates(direction);
    _busy = true;
    try {
      if (candidates.isEmpty) {
        if (auto && handsFree) await voice.speak('Fin de la lista');
        return;
      }
      for (final target in candidates) {
        if (handsFree) {
          await _ref.read(playerControllerProvider(from).notifier).pause();
          await voice.speak(_announcement(target));
          // Si mientras hablaba la persona eligió otra cosa, se respeta.
          if (_ref.read(playQueueProvider).current?.id != from.id) return;
        }
        final status = await _ref
            .read(playerControllerProvider(target).notifier)
            .playFresh(autoplay: auto);
        if (status == PlayerStatus.idle) {
          // Quedó esperando confirmación (OneListen lanzado sin pedirlo).
          if (handsFree) {
            await voice.speak(
                'Es de una sola escucha. Pulsa reproducir para escucharlo.');
          }
          return;
        }
        if (status != PlayerStatus.locked && status != PlayerStatus.error) {
          return;
        }
      }
    } finally {
      _busy = false;
    }
  }

  String _announcement(Post p) {
    final title = (p.title?.isNotEmpty ?? false) ? p.title! : 'sin título';
    return 'De ${p.authorLabel}: $title';
  }
}

/// Órdenes del sistema (notificación, pantalla de bloqueo, auriculares).
final remoteCommandsProvider = Provider<Stream<RemoteCommand>>(
    (ref) => ref.watch(audioHandlerProvider).remote);

/// Lleva las órdenes del sistema a la publicación de la cola que está activa. Se enruta aquí
/// y no por el motor de audio: así siguen funcionando aunque el reproductor del audio que
/// acaba de terminar ya se haya liberado (p. ej. confirmar un OneListen con el auricular).
final remoteRouterProvider = Provider<void>((ref) {
  final sub = ref.watch(remoteCommandsProvider).listen((c) {
    final current = ref.read(playQueueProvider).current;
    if (current == null) return;
    ref.read(playerControllerProvider(current).notifier).onRemote(c);
  });
  ref.onDispose(sub.cancel);
});

final queueNavigatorProvider =
    Provider<QueueNavigator>((ref) => QueueNavigator(ref));

final AutoDisposeStateNotifierProviderFamily<PlayerController, PlayerState,
        Post> playerControllerProvider =
    StateNotifierProvider.autoDispose
        .family<PlayerController, PlayerState, Post>((ref, post) {
  final ctrl = PlayerController(
    post,
    ref.watch(playbackRepositoryProvider),
    ref.watch(audioEngineFactoryProvider),
    onStart: () {
      ref.read(activePostProvider.notifier).state = post.id;
      ref.read(playQueueProvider.notifier).select(post);
    },
    neighbors: () {
      final q = ref.read(playQueueProvider);
      // Solo cuenta si la cola está apuntando a esta publicación.
      if (q.current?.id != post.id) return (previous: false, next: false);
      return (previous: q.hasPrevious, next: q.hasNext);
    },
    // Se toma el navegador al momento (el reproductor puede liberarse antes de que acabe).
    onNavigate: (direction) =>
        ref.read(queueNavigatorProvider).go(post, direction),
    onCompleted: () => ref.read(queueNavigatorProvider).go(post, 1, auto: true),
  );
  // Una sola publicación suena a la vez: al empezar otra, esta se pausa.
  ref.listen<String?>(activePostProvider, (_, id) {
    if (id != post.id) ctrl.pause();
  });
  // Mientras suena (o carga) el audio sigue vivo aunque se salga de la pantalla o la lista:
  // así el audio continúa en segundo plano y la notificación puede controlarlo.
  KeepAliveLink? link;
  ctrl.addListener((s) {
    final active =
        s.status == PlayerStatus.playing || s.status == PlayerStatus.loading;
    if (active) {
      link ??= ref.keepAlive();
    } else {
      link?.close();
      link = null;
    }
  }, fireImmediately: false);
  return ctrl;
});

import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../posts/domain/post.dart';
import '../data/audio_engine.dart';
import '../data/audio_handler.dart';
import '../data/playback_repository_impl.dart';
import '../domain/playback.dart';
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
      ..add(e.errors.listen((_) => _onEngineError()))
      ..add(e.remote.listen(onRemote));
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
  Future<void> playFresh() async {
    if (_busy) return;
    switch (state.status) {
      case PlayerStatus.playing || PlayerStatus.loading || PlayerStatus.locked:
        return;
      case PlayerStatus.idle ||
            PlayerStatus.paused ||
            PlayerStatus.error ||
            PlayerStatus.finished:
        _grant = null;
        state =
            state.copyWith(status: PlayerStatus.idle, position: Duration.zero);
        await _start();
    }
  }

  Future<void> _start() async {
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
        final grant = await _repo.play(_post.id);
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

final AutoDisposeStateNotifierProviderFamily<PlayerController, PlayerState,
        Post> playerControllerProvider =
    StateNotifierProvider.autoDispose
        .family<PlayerController, PlayerState, Post>((ref, post) {
  // Pasa a la publicación anterior (-1) o siguiente (1) de la cola, saltando las que
  // estén bloqueadas o fallen.
  Future<void> advance(int direction) async {
    final q = ref.read(playQueueProvider);
    if (q.current?.id != post.id) return;
    for (final target in q.candidates(direction)) {
      await ref.read(playerControllerProvider(target).notifier).playFresh();
      final st = ref.read(playerControllerProvider(target)).status;
      if (st != PlayerStatus.locked && st != PlayerStatus.error) return;
    }
  }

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
    onNavigate: advance,
    onCompleted: () => advance(1),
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

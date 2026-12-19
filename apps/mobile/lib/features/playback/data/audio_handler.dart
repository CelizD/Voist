import 'dart:async';

import 'package:audio_service/audio_service.dart';
import 'package:audio_session/audio_session.dart';
import 'package:just_audio/just_audio.dart';

/// Datos que se muestran en la notificación y la pantalla de bloqueo.
class AudioMeta {
  const AudioMeta({
    required this.id,
    required this.title,
    this.artist,
    this.duration,
    this.oneListen = false,
    this.hasPrevious = false,
    this.hasNext = false,
  });

  final String id;
  final String title;
  final String? artist;

  /// `null` en OneListen: no se enseña una barra que invite a adelantar.
  final Duration? duration;

  /// OneListen: un solo control (reproducir/pausar), sin buscar ni saltar.
  final bool oneListen;

  /// Hay otra publicación antes/después en la cola.
  final bool hasPrevious;
  final bool hasNext;
}

/// Lo que el sistema pide desde la notificación, la pantalla de bloqueo o unos auriculares.
/// No se ejecuta directo sobre el reproductor: lo decide el controlador, porque continuar un
/// OneListen exige volver a pedir permiso al servidor.
enum RemoteCommand { play, pause, rewind, forward, previous, next }

const skipStep = 10;

/// Estado de reproducción que se publica al sistema. Pura, para poder probarla sin plataforma.
PlaybackState buildPlaybackState({
  required bool playing,
  required ProcessingState processing,
  required Duration position,
  required Duration buffered,
  required double speed,
  required bool oneListen,
  bool hasPrevious = false,
  bool hasNext = false,
}) {
  final play = playing ? MediaControl.pause : MediaControl.play;
  final controls = <MediaControl>[
    if (hasPrevious) MediaControl.skipToPrevious,
    if (!oneListen) MediaControl.rewind,
    play,
    if (!oneListen) MediaControl.fastForward,
    if (hasNext) MediaControl.skipToNext,
  ];
  // Android muestra como máximo tres en la vista compacta: la cola tiene prioridad.
  final queueNav = hasPrevious || hasNext;
  final compact = <int>[
    for (var i = 0; i < controls.length; i++)
      if (queueNav
          ? (controls[i] == play ||
              controls[i] == MediaControl.skipToPrevious ||
              controls[i] == MediaControl.skipToNext)
          : true)
        i,
  ].take(3).toList();
  return PlaybackState(
    controls: controls,
    // Sin `seek` en los sistemas: en OneListen no se puede retroceder y ni en ilimitado
    // se expone una barra editable para no saltarse el control del controlador.
    systemActions: const {},
    androidCompactActionIndices: compact,
    processingState: const {
      ProcessingState.idle: AudioProcessingState.idle,
      ProcessingState.loading: AudioProcessingState.loading,
      ProcessingState.buffering: AudioProcessingState.buffering,
      ProcessingState.ready: AudioProcessingState.ready,
      ProcessingState.completed: AudioProcessingState.completed,
    }[processing]!,
    playing: playing,
    updatePosition: position,
    bufferedPosition: buffered,
    speed: speed,
  );
}

/// Dueño único del reproductor del sistema: con él la notificación y los controles de la
/// pantalla de bloqueo siguen vivos cuando la app pasa a segundo plano.
class VoistAudioHandler extends BaseAudioHandler {
  VoistAudioHandler() {
    player.playbackEventStream.listen(_broadcast, onError: (Object _) {});
    unawaited(_setupSession());
  }

  final AudioPlayer player = AudioPlayer();
  final _remote = StreamController<RemoteCommand>.broadcast();
  Object? _owner;
  bool _oneListen = false;
  bool _hasPrevious = false;
  bool _hasNext = false;

  /// Quién está sonando ahora; los demás motores ignoran los eventos del reproductor.
  Object? get owner => _owner;

  Stream<RemoteCommand> get remote => _remote.stream;

  final _interrupted = StreamController<void>.broadcast();
  Stream<void> get interrupted => _interrupted.stream;

  Future<void> _setupSession() async {
    final session = await AudioSession.instance;
    await session.configure(const AudioSessionConfiguration.speech());
    session.becomingNoisyEventStream.listen((_) => _interrupted.add(null));
    session.interruptionEventStream.listen((e) {
      // Llamada o pérdida de foco: se pausa y la sesión OneListen queda dentro de su ventana.
      if (e.begin) _interrupted.add(null);
    });
  }

  /// Un motor toma el reproductor y publica qué suena.
  void claim(Object owner, AudioMeta? meta) {
    _owner = owner;
    _oneListen = meta?.oneListen ?? false;
    _hasPrevious = meta?.hasPrevious ?? false;
    _hasNext = meta?.hasNext ?? false;
    if (meta == null) {
      mediaItem.add(null);
    } else {
      mediaItem.add(MediaItem(
        id: meta.id,
        title: meta.title,
        artist: meta.artist,
        duration: meta.duration,
      ));
    }
    _broadcast(player.playbackEvent);
  }

  /// El motor termina: si seguía siendo el dueño, se apaga la notificación.
  Future<void> release(Object owner) async {
    if (_owner != owner) return;
    _owner = null;
    mediaItem.add(null);
    await player.stop();
    _broadcast(player.playbackEvent);
  }

  void _broadcast(PlaybackEvent e) {
    if (_owner == null) {
      playbackState.add(PlaybackState());
      return;
    }
    playbackState.add(buildPlaybackState(
      playing: player.playing,
      processing: player.processingState,
      position: player.position,
      buffered: player.bufferedPosition,
      speed: player.speed,
      oneListen: _oneListen,
      hasPrevious: _hasPrevious,
      hasNext: _hasNext,
    ));
  }

  @override
  Future<void> play() async => _remote.add(RemoteCommand.play);

  @override
  Future<void> pause() async => _remote.add(RemoteCommand.pause);

  @override
  Future<void> stop() async => _remote.add(RemoteCommand.pause);

  @override
  Future<void> rewind() async {
    if (!_oneListen) _remote.add(RemoteCommand.rewind);
  }

  @override
  Future<void> fastForward() async {
    if (!_oneListen) _remote.add(RemoteCommand.forward);
  }

  @override
  Future<void> skipToPrevious() async => _remote.add(RemoteCommand.previous);

  @override
  Future<void> skipToNext() async => _remote.add(RemoteCommand.next);
}

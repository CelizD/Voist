import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:just_audio/just_audio.dart';

import 'audio_handler.dart';

/// Abstracción del reproductor (permite probar el controlador sin audio real).
abstract class AudioEngine {
  /// Carga una URL (archivo o lista HLS) y deja el reproductor listo.
  /// `meta` alimenta la notificación y la pantalla de bloqueo.
  Future<void> load(String url, {AudioMeta? meta});
  Future<void> play();
  Future<void> pause();
  Future<void> seek(Duration position);
  Future<void> setSpeed(double speed);
  Stream<bool> get playing;
  Stream<Duration> get position;

  /// Emite cuando el audio llegó al final.
  Stream<void> get completed;

  /// Emite cuando el sistema pide parar: auriculares/Bluetooth desconectados o una llamada.
  Stream<void> get interrupted;

  /// Errores de reproducción (p. ej. corte de red).
  Stream<Object> get errors;

  /// Órdenes del sistema (notificación, pantalla de bloqueo, auriculares).
  Stream<RemoteCommand> get remote;
  Future<void> dispose();
}

/// Motor sobre el reproductor compartido del [VoistAudioHandler] (audio en segundo plano).
class BackgroundAudioEngine implements AudioEngine {
  BackgroundAudioEngine(this._h) {
    _subs
      ..add(_h.player.playbackEventStream.listen((_) {},
          onError: (Object e, StackTrace _) {
        if (_mine) _errors.add(e);
      }))
      ..add(_h.interrupted.listen((_) {
        if (_mine) _interrupted.add(null);
      }))
      ..add(_h.remote.listen((c) {
        if (_mine) _remote.add(c);
      }));
  }

  final VoistAudioHandler _h;
  final _interrupted = StreamController<void>.broadcast();
  final _errors = StreamController<Object>.broadcast();
  final _remote = StreamController<RemoteCommand>.broadcast();
  final _subs = <StreamSubscription<Object?>>[];

  bool get _mine => _h.owner == this;

  Stream<T> _own<T>(Stream<T> s) => s.where((_) => _mine);

  @override
  Future<void> load(String url, {AudioMeta? meta}) async {
    _h.claim(this, meta);
    await _h.player.setUrl(url);
  }

  @override
  Future<void> play() => _h.player.play();

  @override
  Future<void> pause() => _mine ? _h.player.pause() : Future.value();

  @override
  Future<void> seek(Duration position) => _h.player.seek(position);

  @override
  Future<void> setSpeed(double speed) => _h.player.setSpeed(speed);

  @override
  Stream<bool> get playing => _own(_h.player.playingStream);

  @override
  Stream<Duration> get position => _own(_h.player.positionStream);

  @override
  Stream<void> get completed => _own(_h.player.processingStateStream
      .where((s) => s == ProcessingState.completed));

  @override
  Stream<void> get interrupted => _interrupted.stream;

  @override
  Stream<Object> get errors => _errors.stream;

  @override
  Stream<RemoteCommand> get remote => _remote.stream;

  @override
  Future<void> dispose() async {
    for (final s in _subs) {
      await s.cancel();
    }
    await _h.release(this);
    await _interrupted.close();
    await _errors.close();
    await _remote.close();
  }
}

/// Se reemplaza en `main` por el manejador inicializado con `AudioService.init`.
final audioHandlerProvider = Provider<VoistAudioHandler>(
    (ref) => throw UnimplementedError('audioHandlerProvider sin inicializar'));

/// El manejador se lee al crear el motor (primer toque), no al construir la lista.
final audioEngineFactoryProvider = Provider<AudioEngine Function()>(
    (ref) => () => BackgroundAudioEngine(ref.read(audioHandlerProvider)));

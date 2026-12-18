import 'dart:async';

import 'package:audio_session/audio_session.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:just_audio/just_audio.dart';

/// Abstracción del reproductor (permite probar el controlador sin audio real).
abstract class AudioEngine {
  /// Carga una URL (archivo o lista HLS) y deja el reproductor listo.
  Future<void> load(String url);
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
  Future<void> dispose();
}

class JustAudioEngine implements AudioEngine {
  JustAudioEngine() {
    unawaited(_setupSession());
    _subs.add(_p.playbackEventStream
        .listen((_) {}, onError: (Object e, StackTrace _) => _errors.add(e)));
  }

  final AudioPlayer _p = AudioPlayer();
  final _interrupted = StreamController<void>.broadcast();
  final _errors = StreamController<Object>.broadcast();
  final _subs = <StreamSubscription<Object?>>[];

  Future<void> _setupSession() async {
    final session = await AudioSession.instance;
    await session.configure(const AudioSessionConfiguration.speech());
    _subs
      ..add(session.becomingNoisyEventStream
          .listen((_) => _interrupted.add(null)))
      ..add(session.interruptionEventStream.listen((e) {
        // Llamada o pérdida de foco: se pausa y la sesión OneListen queda dentro de su ventana de reanudación.
        if (e.begin) _interrupted.add(null);
      }));
  }

  @override
  Future<void> load(String url) => _p.setUrl(url);

  @override
  Future<void> play() => _p.play();

  @override
  Future<void> pause() => _p.pause();

  @override
  Future<void> seek(Duration position) => _p.seek(position);

  @override
  Future<void> setSpeed(double speed) => _p.setSpeed(speed);

  @override
  Stream<bool> get playing => _p.playingStream;

  @override
  Stream<Duration> get position => _p.positionStream;

  @override
  Stream<void> get completed =>
      _p.processingStateStream.where((s) => s == ProcessingState.completed);

  @override
  Stream<void> get interrupted => _interrupted.stream;

  @override
  Stream<Object> get errors => _errors.stream;

  @override
  Future<void> dispose() async {
    for (final s in _subs) {
      await s.cancel();
    }
    await _interrupted.close();
    await _errors.close();
    await _p.dispose();
  }
}

final audioEngineFactoryProvider =
    Provider<AudioEngine Function()>((ref) => JustAudioEngine.new);

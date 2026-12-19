import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:just_audio/just_audio.dart';
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';

/// Abstracción de la captura de audio (permite probar el controlador sin micrófono).
abstract class RecorderService {
  Future<bool> ensurePermission();
  Future<void> start(String path);
  Future<void> pause();
  Future<void> resume();

  /// Detiene y devuelve la ruta del archivo (o `null` si no se grabó nada).
  Future<String?> stop();
  Future<void> cancel();

  /// Nivel de entrada normalizado 0..1 (para la onda en vivo).
  Stream<double> get levels;
  Future<void> dispose();
}

/// AAC en .m4a, mono, 64 kbps: el formato objetivo del plan (el servidor lo normaliza igualmente).
class RecordPackageService implements RecorderService {
  final AudioRecorder _rec = AudioRecorder();

  @override
  Future<bool> ensurePermission() => _rec.hasPermission();

  @override
  Future<void> start(String path) => _rec.start(
        const RecordConfig(
          encoder: AudioEncoder.aacLc,
          bitRate: 64000,
          sampleRate: 44100,
          numChannels: 1,
        ),
        path: path,
      );

  @override
  Future<void> pause() => _rec.pause();

  @override
  Future<void> resume() => _rec.resume();

  @override
  Future<String?> stop() => _rec.stop();

  @override
  Future<void> cancel() => _rec.cancel();

  @override
  Stream<double> get levels => _rec
      .onAmplitudeChanged(const Duration(milliseconds: 100))
      // dBFS (-60..0) → 0..1
      .map((a) => ((a.current + 60) / 60).clamp(0.0, 1.0));

  @override
  Future<void> dispose() => _rec.dispose();
}

final recorderServiceProvider = Provider<RecorderService>((ref) {
  final s = RecordPackageService();
  ref.onDispose(s.dispose);
  return s;
});

/// Ruta temporal del archivo a grabar (se sobrescribe en pruebas).
final recordingPathProvider = Provider<Future<String> Function()>((ref) {
  return () async {
    final dir = await getTemporaryDirectory();
    return '${dir.path}/voist_${DateTime.now().millisecondsSinceEpoch}.m4a';
  };
});

/// Reproducción local de la grabación antes de publicarla.
abstract class PreviewPlayer {
  Future<void> load(String path);
  Future<void> play();
  Future<void> pause();
  Future<void> seek(Duration position);
  Stream<bool> get playing;
  Stream<Duration> get position;
  Future<void> dispose();
}

class JustAudioPreviewPlayer implements PreviewPlayer {
  final AudioPlayer _p = AudioPlayer();

  @override
  Future<void> load(String path) => _p.setFilePath(path);

  @override
  Future<void> play() => _p.play();

  @override
  Future<void> pause() => _p.pause();

  @override
  Future<void> seek(Duration position) => _p.seek(position);

  @override
  Stream<bool> get playing => _p.playingStream;

  @override
  Stream<Duration> get position => _p.positionStream;

  @override
  Future<void> dispose() => _p.dispose();
}

final previewPlayerFactoryProvider =
    Provider<PreviewPlayer Function()>((ref) => JustAudioPreviewPlayer.new);

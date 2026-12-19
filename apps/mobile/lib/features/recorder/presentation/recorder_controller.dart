import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/config/config.dart';
import '../data/recorder_service.dart';

enum RecorderStatus { idle, recording, paused, recorded, error }

class RecorderState {
  const RecorderState({
    this.status = RecorderStatus.idle,
    this.elapsed = Duration.zero,
    this.levels = const [],
    this.path,
    this.error,
  });

  final RecorderStatus status;
  final Duration elapsed;

  /// Últimos niveles de entrada (0..1) para dibujar la onda en vivo.
  final List<double> levels;
  final String? path;
  final String? error;

  RecorderState copyWith({
    RecorderStatus? status,
    Duration? elapsed,
    List<double>? levels,
    String? path,
    String? error,
  }) =>
      RecorderState(
        status: status ?? this.status,
        elapsed: elapsed ?? this.elapsed,
        levels: levels ?? this.levels,
        path: path ?? this.path,
        error: error,
      );
}

final recorderControllerProvider =
    NotifierProvider<RecorderController, RecorderState>(
        () => RecorderController(maxRecording));

/// Grabadora de la bio de voz: la misma lógica con límite de 30 s y estado propio.
final voiceBioRecorderProvider =
    NotifierProvider<RecorderController, RecorderState>(
        () => RecorderController(maxVoiceBio));

class RecorderController extends Notifier<RecorderState> {
  RecorderController(this.maxDuration);

  /// Al llegar a este tiempo la grabación se detiene sola.
  final Duration maxDuration;

  static const _tick = Duration(milliseconds: 100);
  static const _maxLevels = 60;

  Timer? _timer;
  StreamSubscription<double>? _levelSub;

  RecorderService get _rec => ref.read(recorderServiceProvider);

  @override
  RecorderState build() {
    ref.onDispose(_stopTimers);
    return const RecorderState();
  }

  void _stopTimers() {
    _timer?.cancel();
    _timer = null;
    _levelSub?.cancel();
    _levelSub = null;
  }

  void _startTimers() {
    _timer = Timer.periodic(_tick, (_) {
      if (state.status != RecorderStatus.recording) {
        return;
      }
      final next = state.elapsed + _tick;
      state = state.copyWith(elapsed: next);
      if (next >= maxDuration) {
        stop(); // límite alcanzado
      }
    });
    _levelSub = _rec.levels.listen((v) {
      if (state.status != RecorderStatus.recording) {
        return;
      }
      final l = [...state.levels, v];
      state = state.copyWith(
          levels: l.length > _maxLevels ? l.sublist(l.length - _maxLevels) : l);
    });
  }

  Future<void> start() async {
    if (state.status == RecorderStatus.recording ||
        state.status == RecorderStatus.paused) {
      return;
    }
    try {
      if (!await _rec.ensurePermission()) {
        state = const RecorderState(
          status: RecorderStatus.error,
          error:
              'Necesitamos permiso del micrófono para grabar. Actívalo en Ajustes.',
        );
        return;
      }
      final path = await ref.read(recordingPathProvider)();
      await _rec.start(path);
      state = RecorderState(status: RecorderStatus.recording, path: path);
      _startTimers();
    } catch (e) {
      _stopTimers();
      state = RecorderState(
          status: RecorderStatus.error,
          error: 'No se pudo iniciar la grabación: $e');
    }
  }

  Future<void> pause() async {
    if (state.status != RecorderStatus.recording) {
      return;
    }
    await _rec.pause();
    state = state.copyWith(status: RecorderStatus.paused);
  }

  Future<void> resume() async {
    if (state.status != RecorderStatus.paused) {
      return;
    }
    await _rec.resume();
    state = state.copyWith(status: RecorderStatus.recording);
  }

  Future<void> stop() async {
    if (state.status != RecorderStatus.recording &&
        state.status != RecorderStatus.paused) {
      return;
    }
    _stopTimers();
    final path = await _rec.stop();
    state = path == null
        ? const RecorderState(
            status: RecorderStatus.error, error: 'No se grabó audio')
        : state.copyWith(status: RecorderStatus.recorded, path: path);
  }

  /// Descarta la grabación en curso o terminada y vuelve al inicio.
  Future<void> discard() async {
    _stopTimers();
    if (state.status == RecorderStatus.recording ||
        state.status == RecorderStatus.paused) {
      await _rec.cancel();
    }
    state = const RecorderState();
  }
}

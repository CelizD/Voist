import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_tts/flutter_tts.dart';

/// Voz del sistema para el modo manos libres: dice qué va a sonar antes de reproducirlo.
abstract class Announcer {
  /// Termina cuando la frase acabó de decirse (o falló: nunca bloquea la reproducción).
  Future<void> speak(String text);
  Future<void> stop();
}

class TtsAnnouncer implements Announcer {
  FlutterTts? _tts;

  Future<FlutterTts> _ready() async {
    final t = _tts;
    if (t != null) return t;
    final n = FlutterTts();
    await n.awaitSpeakCompletion(true);
    await n.setLanguage('es-ES');
    return _tts = n;
  }

  @override
  Future<void> speak(String text) async {
    try {
      final t = await _ready();
      await t.speak(text).timeout(const Duration(seconds: 20));
    } catch (_) {
      // Sin voz instalada o sin motor: se sigue sin el aviso.
    }
  }

  @override
  Future<void> stop() async {
    try {
      await _tts?.stop();
    } catch (_) {}
  }
}

final announcerProvider = Provider<Announcer>((ref) => TtsAnnouncer());

/// Modo manos libres: sigue la cola solo y dice cada audio antes de oírlo.
final handsFreeProvider = StateProvider<bool>((ref) => false);

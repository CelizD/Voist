/// Permiso de escucha que concede la API (`POST /posts/:id/play`).
class ListenGrant {
  const ListenGrant({
    required this.oneListen,
    required this.durationMs,
    required this.url,
    this.sessionId,
    this.positionMs = 0,
    this.heartbeat = const Duration(seconds: 10),
  });

  factory ListenGrant.fromJson(Map<String, dynamic> j, String apiBase) {
    final one = j['mode'] == 'ONE_LISTEN';
    final raw = (one ? j['playlistUrl'] : j['url']) as String;
    // La lista HLS llega como ruta relativa a la API (`/v1/...`).
    final origin = Uri.parse(apiBase).replace(path: '', query: null).toString();
    return ListenGrant(
      oneListen: one,
      durationMs: (j['durationMs'] as num?)?.toInt() ?? 0,
      url: raw.startsWith('/') ? '$origin$raw' : raw,
      sessionId: j['sessionId'] as String?,
      positionMs: (j['positionMs'] as num?)?.toInt() ?? 0,
      heartbeat: Duration(
          seconds: (j['heartbeatEverySeconds'] as num?)?.toInt() ?? 10),
    );
  }

  final bool oneListen;
  final int durationMs;
  final String url;
  final String? sessionId;
  final int positionMs;
  final Duration heartbeat;
}

abstract class PlaybackRepository {
  /// [confirmed] solo se envía cuando la persona confirmó explícitamente un OneListen lanzado por autoplay.
  Future<ListenGrant> play(String postId,
      {bool autoplay = false, bool confirmed = false});
  Future<void> heartbeat(String sessionId, int positionMs);
  Future<void> pause(String sessionId);

  /// Avisa que terminó; devuelve `false` si el servidor aún no la da por escuchada completa.
  Future<bool> finish(String sessionId);
}

/// Códigos de error de reproducción (estables, definidos por la API).
abstract class PlaybackCodes {
  static const consumed = 'ONE_LISTEN_CONSUMED';
  static const expired = 'ONE_LISTEN_EXPIRED';
  static const otherDevice = 'ACTIVE_ON_OTHER_DEVICE';
  static const notStreamable = 'NOT_STREAMABLE';
  static const notFinished = 'NOT_FINISHED';
  static const confirmationRequired = 'CONFIRMATION_REQUIRED';
}

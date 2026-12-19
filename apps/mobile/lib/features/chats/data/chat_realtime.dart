import 'dart:async';
import 'dart:convert';

import 'package:web_socket_channel/io.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

/// Algo cambió en el chat (la app vuelve a pedir lo que le interese por la API) o la otra persona está grabando.
class ChatEvent {
  const ChatEvent(this.type,
      {this.conversationId, this.messageId, this.userId, this.on = false});

  factory ChatEvent.fromJson(Map<String, dynamic> j) => ChatEvent(
        j['type'] as String? ?? 'unknown',
        conversationId: j['conversationId'] as String?,
        messageId: j['messageId'] as String?,
        userId: j['userId'] as String?,
        on: j['on'] as bool? ?? false,
      );

  /// `ready`, `message`, `conversation`, `delivered`, `played`, `recording`.
  final String type;
  final String? conversationId;
  final String? messageId;
  final String? userId;
  final bool on;

  /// Cambios que obligan a refrescar listas, contadores y la conversación.
  bool get changesData =>
      const {'message', 'conversation', 'delivered', 'played'}.contains(type);
}

abstract class ChatRealtime {
  Stream<ChatEvent> get events;

  /// Avisa a la otra persona de que estoy (o dejé de estar) grabando.
  void sendRecording(String conversationId, bool on);
  void dispose();
}

/// Sin conexión en vivo (sesión cerrada, tests): la app sigue funcionando con el sondeo periódico.
class NoChatRealtime implements ChatRealtime {
  @override
  Stream<ChatEvent> get events => const Stream.empty();

  @override
  void sendRecording(String conversationId, bool on) {}

  @override
  void dispose() {}
}

/// WebSocket contra `/chats/ws` con reconexión (1 s, 2 s, 4 s… hasta 30 s). Si la conexión se rechaza
/// (p. ej. token caducado) pide primero [refreshSession] para renovar el token antes de reintentar.
class WsChatRealtime implements ChatRealtime {
  WsChatRealtime({
    required this.baseUrl,
    required this.readToken,
    required this.refreshSession,
    WebSocketChannel Function(Uri uri)? connector,
    Duration Function(int attempt)? backoff,
  })  : _connector = connector ?? ((u) => IOWebSocketChannel.connect(u)),
        _backoff = backoff ??
            ((n) => Duration(seconds: (1 << (n > 5 ? 5 : n)).clamp(1, 30))) {
    unawaited(_run());
  }

  /// Base de la API (`https://host/v1`).
  final String baseUrl;
  final Future<String?> Function() readToken;
  final Future<void> Function() refreshSession;
  final WebSocketChannel Function(Uri uri) _connector;
  final Duration Function(int attempt) _backoff;

  final _events = StreamController<ChatEvent>.broadcast();
  WebSocketChannel? _channel;
  bool _disposed = false;
  Completer<void>? _wake;

  @override
  Stream<ChatEvent> get events => _events.stream;

  Uri _uri(String token) {
    final base = Uri.parse('$baseUrl/chats/ws');
    return base.replace(
      scheme: base.scheme == 'https' ? 'wss' : 'ws',
      queryParameters: {'access_token': token},
    );
  }

  Future<void> _run() async {
    var attempt = 0;
    while (!_disposed) {
      var connected = false;
      try {
        final token = await readToken();
        if (token == null) {
          await _sleep(const Duration(seconds: 5));
          continue;
        }
        final ch = _connector(_uri(token));
        _channel = ch;
        await ch.ready;
        connected = true;
        attempt = 0;
        await for (final raw in ch.stream) {
          if (_disposed) break;
          try {
            final j = jsonDecode(raw as String);
            if (j is Map<String, dynamic>) _events.add(ChatEvent.fromJson(j));
          } catch (_) {
            // un mensaje ilegible se ignora
          }
        }
      } catch (_) {
        // se reintenta abajo
      }
      _channel = null;
      if (_disposed) break;
      if (!connected) {
        attempt++;
        try {
          await refreshSession(); // un 401 por token caducado se arregla renovándolo
        } catch (_) {}
      }
      await _sleep(_backoff(attempt));
    }
  }

  Future<void> _sleep(Duration d) {
    _wake = Completer<void>();
    return Future.any([Future<void>.delayed(d), _wake!.future]);
  }

  @override
  void sendRecording(String conversationId, bool on) {
    try {
      _channel?.sink.add(jsonEncode(
          {'type': 'recording', 'conversationId': conversationId, 'on': on}));
    } catch (_) {}
  }

  @override
  void dispose() {
    _disposed = true;
    _wake?.complete();
    _channel?.sink.close();
    _events.close();
  }
}

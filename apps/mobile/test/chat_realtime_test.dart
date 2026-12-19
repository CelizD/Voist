import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:stream_channel/stream_channel.dart';
import 'package:voist/features/chats/data/chat_realtime.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

class _Chan extends StreamChannelMixin<dynamic> implements WebSocketChannel {
  _Chan({this.fail = false});
  final bool fail;
  final incoming = StreamController<dynamic>();
  final sent = <dynamic>[];
  bool closed = false;

  @override
  Future<void> get ready => fail ? Future.error('no') : Future.value();
  @override
  Stream<dynamic> get stream => incoming.stream;
  @override
  WebSocketSink get sink => _Sink(this);
  @override
  int? get closeCode => null;
  @override
  String? get closeReason => null;
  @override
  String? get protocol => null;
}

class _Sink implements WebSocketSink {
  _Sink(this.c);
  final _Chan c;
  @override
  void add(dynamic data) => c.sent.add(data);
  @override
  Future<void> close([int? code, String? reason]) async => c.closed = true;
  @override
  void addError(Object error, [StackTrace? st]) {}
  @override
  Future addStream(Stream stream) async {}
  @override
  Future get done async {}
}

void main() {
  test('decodifica eventos, ignora basura, envía «grabando» y reconecta',
      () async {
    final uris = <Uri>[];
    final chans = <_Chan>[];
    var refreshed = 0;
    final rt = WsChatRealtime(
      baseUrl: 'https://api.voist.app/v1',
      readToken: () async => 'tok',
      refreshSession: () async => refreshed++,
      backoff: (_) => const Duration(milliseconds: 5),
      connector: (u) {
        uris.add(u);
        // la primera conexión es rechazada, la segunda funciona
        final c = _Chan(fail: chans.isEmpty);
        chans.add(c);
        return c;
      },
    );
    final got = <ChatEvent>[];
    rt.events.listen(got.add);
    await Future<void>.delayed(const Duration(milliseconds: 80));
    expect(uris.length, greaterThanOrEqualTo(2));
    expect(uris.first.toString(),
        'wss://api.voist.app/v1/chats/ws?access_token=tok');
    expect(refreshed, 1); // solo tras el fallo

    final ok = chans[1];
    ok.incoming.add('basura{');
    ok.incoming.add(jsonEncode(
        {'type': 'played', 'conversationId': 'c1', 'messageId': 'm1'}));
    ok.incoming.add(jsonEncode({
      'type': 'recording',
      'conversationId': 'c1',
      'userId': 'u',
      'on': true
    }));
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(got.map((e) => e.type), ['played', 'recording']);
    expect(got.first.changesData, isTrue);
    expect(got.last.changesData, isFalse);

    rt.sendRecording('c1', true);
    expect(jsonDecode(ok.sent.single as String),
        {'type': 'recording', 'conversationId': 'c1', 'on': true});

    // si el servidor cierra, vuelve a conectar
    final before = chans.length;
    await ok.incoming.close();
    await Future<void>.delayed(const Duration(milliseconds: 40));
    expect(chans.length, greaterThan(before));

    rt.dispose();
    expect(chans.last.closed, isTrue);
  });
}

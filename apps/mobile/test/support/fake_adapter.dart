import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';

typedef FakeHandler = FutureOr<ResponseBody> Function(
  RequestOptions options,
  List<int> body,
);

/// Adaptador HTTP falso: enruta cada petición a un manejador y guarda el historial.
class FakeAdapter implements HttpClientAdapter {
  FakeAdapter(this.handler);

  final FakeHandler handler;
  final List<RequestOptions> log = [];
  final List<List<int>> bodies = [];

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    log.add(options);
    final body = <int>[];
    if (requestStream != null) {
      await for (final chunk in requestStream) {
        body.addAll(chunk);
      }
    }
    bodies.add(body);
    return handler(options, body);
  }

  @override
  void close({bool force = false}) {}

  int count(String method, String path) =>
      log.where((o) => o.method == method && o.path == path).length;
}

ResponseBody jsonBody(Object? data, [int status = 200]) =>
    ResponseBody.fromString(
      jsonEncode(data),
      status,
      headers: {
        Headers.contentTypeHeader: ['application/json'],
      },
    );

Map<String, dynamic> bodyJson(List<int> body) =>
    jsonDecode(utf8.decode(body)) as Map<String, dynamic>;

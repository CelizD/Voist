import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sentry/sentry.dart';
import 'package:voist/core/network/api_client.dart';
import 'package:voist/core/observability/error_reporter.dart';

class FakeReporter implements ErrorReporter {
  final captured = <Object>[];
  Object? failWith;

  @override
  Future<void> capture(Object error, StackTrace? stack) async {
    if (failWith != null) throw failWith!;
    captured.add(error);
  }

  @override
  Future<void> close() async {}
}

void main() {
  test('lo esperado no se reporta; lo inesperado sí', () {
    expect(shouldReport(const ApiException('x', status: 400)), isFalse);
    expect(shouldReport(const SocketException('sin red')), isFalse);
    expect(shouldReport(StateError('bug')), isTrue);
  });

  test('un evento de Sentry sale sin usuario ni petición', () {
    final e = scrubSentryEvent(SentryEvent(
      user: SentryUser(id: '1', email: 'a@b.c', ipAddress: '1.2.3.4'),
      request: SentryRequest(url: 'https://x/y?token=T', cookies: 'a=b'),
      message: SentryMessage('boom'),
    ));
    expect(e.user, isNull);
    expect(e.request, isNull);
    expect(e.message?.formatted, 'boom');
  });

  group('installErrorHandlers', () {
    late FakeReporter reporter;
    FlutterExceptionHandler? flutterHandler;
    bool Function(Object, StackTrace)? platformHandler;
    final shown = <FlutterErrorDetails>[];

    setUp(() {
      reporter = FakeReporter();
      shown.clear();
      installErrorHandlers(
        reporter,
        previous: shown.add,
        setFlutterHandler: (h) => flutterHandler = h,
        setPlatformHandler: (h) => platformHandler = h,
      );
    });

    test('errores de Flutter: se muestran y se reportan', () {
      final err = StateError('widget roto');
      flutterHandler!(FlutterErrorDetails(exception: err));
      expect(shown, hasLength(1));
      expect(reporter.captured, [err]);
    });

    test('errores asíncronos: se reportan y se dan por gestionados', () {
      final err = ArgumentError('zona');
      expect(platformHandler!(err, StackTrace.current), isTrue);
      expect(reporter.captured, [err]);
    });

    test('los esperados se muestran pero no se reportan', () {
      flutterHandler!(
          const FlutterErrorDetails(exception: ApiException('no autorizado')));
      expect(platformHandler!(const SocketException('x'), StackTrace.empty),
          isTrue);
      expect(reporter.captured, isEmpty);
      expect(shown, hasLength(1));
    });
  });

  test('sin SENTRY_DSN el reportero no hace nada', () async {
    final r = await buildErrorReporter();
    expect(r, isA<NoopErrorReporter>());
    await r.capture(StateError('x'), null);
    await r.close();
  });
}

import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:sentry/sentry.dart';

import '../config/config.dart';
import '../network/api_client.dart';

/// Destino de los errores inesperados de la app (F00.07). Sin `SENTRY_DSN` no sale nada del móvil.
abstract class ErrorReporter {
  Future<void> capture(Object error, StackTrace? stack);
  Future<void> close();
}

class NoopErrorReporter implements ErrorReporter {
  @override
  Future<void> capture(Object error, StackTrace? stack) async {}

  @override
  Future<void> close() async {}
}

/// Sentry con el paquete Dart puro: recoge los errores de Dart, no los fallos nativos (eso exigiría
/// `sentry_flutter` y configuración de Android/iOS).
class SentryErrorReporter implements ErrorReporter {
  SentryErrorReporter._();

  static Future<SentryErrorReporter> init(
      {required String dsn,
      required String environment,
      String? release}) async {
    await Sentry.init((o) {
      o.dsn = dsn;
      o.environment = environment;
      o.release = release;
      o.sendDefaultPii = false;
      o.tracesSampleRate = 0;
      o.beforeSend = (event, hint) => scrubSentryEvent(event);
    });
    return SentryErrorReporter._();
  }

  @override
  Future<void> capture(Object error, StackTrace? stack) async {
    await Sentry.captureException(error, stackTrace: stack);
  }

  @override
  Future<void> close() => Sentry.close();
}

/// Quita datos personales de un evento antes de enviarlo.
SentryEvent scrubSentryEvent(SentryEvent event) {
  event.user = null;
  event.request = null;
  return event;
}

/// Lo esperado no se reporta: errores del servidor ya explicados al usuario y fallos de red.
bool shouldReport(Object error) =>
    error is! ApiException && error is! SocketException;

/// Conecta los errores de Flutter y de zona asíncrona con [reporter]. Devuelve lo necesario para
/// probarlo sin tocar los globales.
void installErrorHandlers(
  ErrorReporter reporter, {
  void Function(FlutterErrorDetails)? previous,
  required void Function(FlutterExceptionHandler?) setFlutterHandler,
  required void Function(bool Function(Object, StackTrace)) setPlatformHandler,
}) {
  final show = previous ?? FlutterError.presentError;
  setFlutterHandler((details) {
    show(details); // sigue saliendo por consola en desarrollo
    if (shouldReport(details.exception)) {
      reporter.capture(details.exception, details.stack);
    }
  });
  setPlatformHandler((error, stack) {
    if (shouldReport(error)) reporter.capture(error, stack);
    return true; // gestionado: no tumba la app
  });
}

/// Reportero según el entorno: Sentry si hay `SENTRY_DSN`, nada si no.
Future<ErrorReporter> buildErrorReporter() async {
  const dsn = String.fromEnvironment('SENTRY_DSN');
  if (dsn.isEmpty) return NoopErrorReporter();
  return SentryErrorReporter.init(
    dsn: dsn,
    environment: appEnv.name,
    release: const String.fromEnvironment('APP_RELEASE').isEmpty
        ? null
        : const String.fromEnvironment('APP_RELEASE'),
  );
}

/// Instala los manejadores globales de verdad.
void installGlobalErrorHandlers(ErrorReporter reporter) => installErrorHandlers(
      reporter,
      setFlutterHandler: (h) => FlutterError.onError = h,
      setPlatformHandler: (h) => PlatformDispatcher.instance.onError = h,
    );

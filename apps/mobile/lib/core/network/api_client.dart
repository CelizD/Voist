import 'dart:async';

import 'package:dio/dio.dart';

import '../storage/token_storage.dart';

class ApiException implements Exception {
  const ApiException(this.message, {this.status, this.code, this.data});

  final String message;
  final int? status;

  /// Mensaje crudo del servidor; algunos son códigos (p. ej. `TERMS_REQUIRED`).
  final String? code;

  /// Cuerpo completo de la respuesta de error (p. ej. `until` y `banned` en una cuenta suspendida).
  final Map<String, dynamic>? data;

  bool get isNetwork => code == 'NETWORK';

  @override
  String toString() => message;
}

ApiException toApiException(Object error) {
  if (error is ApiException) return error;
  if (error is DioException) {
    switch (error.type) {
      case DioExceptionType.connectionError:
      case DioExceptionType.connectionTimeout:
      case DioExceptionType.sendTimeout:
      case DioExceptionType.receiveTimeout:
        return const ApiException('Sin conexión con el servidor',
            code: 'NETWORK');
      default:
    }
    final data = error.response?.data;
    String? msg;
    if (data is Map) {
      final m = data['message'];
      msg = m is List ? m.join('\n') : m?.toString();
    }
    final status = error.response?.statusCode;
    // Los errores de reproducción traen un `code` estable; el resto usa el mensaje como código.
    final serverCode =
        data is Map && data['code'] is String ? data['code'] as String : null;
    return ApiException(
      msg ?? 'Error inesperado${status == null ? '' : ' ($status)'}',
      status: status,
      code: serverCode ?? msg,
      data: data is Map ? Map<String, dynamic>.from(data) : null,
    );
  }
  return ApiException(error.toString());
}

/// Crea el cliente HTTP autenticado: añade el access token y, ante un 401, renueva la sesión
/// una sola vez aunque fallen varias peticiones a la vez, y reintenta la petición original.
Dio createApiDio({
  required String baseUrl,
  required TokenStorage storage,
  required void Function() onSessionExpired,
  HttpClientAdapter? adapter,
}) {
  final options = BaseOptions(
    baseUrl: baseUrl,
    connectTimeout: const Duration(seconds: 15),
    receiveTimeout: const Duration(seconds: 30),
    headers: {'Accept': 'application/json'},
  );
  final dio = Dio(options);
  final refreshDio = Dio(options.copyWith());
  if (adapter != null) {
    dio.httpClientAdapter = adapter;
    refreshDio.httpClientAdapter = adapter;
  }
  dio.interceptors.add(
    AuthInterceptor(
      dio: dio,
      refreshDio: refreshDio,
      storage: storage,
      onSessionExpired: onSessionExpired,
    ),
  );
  return dio;
}

/// Marca una petición como pública (login, registro, refresh): sin token y sin reintento.
Options publicOptions() => Options(extra: {'skipAuth': true});

class AuthInterceptor extends Interceptor {
  AuthInterceptor({
    required this.dio,
    required this.refreshDio,
    required this.storage,
    required this.onSessionExpired,
  });

  final Dio dio;
  final Dio refreshDio;
  final TokenStorage storage;
  final void Function() onSessionExpired;
  Future<Tokens?>? _refreshing;

  @override
  Future<void> onRequest(
      RequestOptions options, RequestInterceptorHandler handler) async {
    if (options.extra['skipAuth'] != true) {
      final t = await storage.read();
      if (t != null) options.headers['Authorization'] = 'Bearer ${t.access}';
    }
    handler.next(options);
  }

  @override
  Future<void> onError(
      DioException err, ErrorInterceptorHandler handler) async {
    final req = err.requestOptions;
    if (err.response?.statusCode != 401 ||
        req.extra['skipAuth'] == true ||
        req.extra['retried'] == true) {
      return handler.next(err);
    }
    final current = await storage.read();
    if (current == null) return handler.next(err);

    Tokens? tokens = current;
    // Si otra petición ya renovó el token mientras esta volaba, basta con reintentar.
    if ('Bearer ${current.access}' == req.headers['Authorization']) {
      try {
        tokens = await _refreshOnce(current);
      } catch (_) {
        return handler
            .next(err); // fallo de red al renovar: no cerrar la sesión
      }
    }
    if (tokens == null) {
      onSessionExpired();
      return handler.next(err);
    }
    req.extra['retried'] = true;
    try {
      handler.resolve(await dio.fetch<dynamic>(req));
    } on DioException catch (e) {
      handler.next(e);
    }
  }

  Future<Tokens?> _refreshOnce(Tokens current) {
    final running = _refreshing;
    if (running != null) return running;
    final f = _refresh(current).whenComplete(() => _refreshing = null);
    _refreshing = f;
    return f;
  }

  Future<Tokens?> _refresh(Tokens current) async {
    try {
      final res = await refreshDio.post<Map<String, dynamic>>(
        '/auth/refresh',
        data: {'refreshToken': current.refresh},
        options: publicOptions(),
      );
      final t = Tokens(res.data!['accessToken'] as String,
          res.data!['refreshToken'] as String);
      await storage.write(t);
      return t;
    } on DioException catch (e) {
      final s = e.response?.statusCode;
      if (s == 400 || s == 401 || s == 403) {
        await storage.clear();
        return null; // refresh rechazado: la sesión terminó
      }
      rethrow;
    }
  }
}

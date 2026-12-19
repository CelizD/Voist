import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../../core/providers/providers.dart';
import '../../../core/storage/token_storage.dart';
import '../domain/auth.dart';

final authRepositoryProvider = Provider<AuthRepository>(
  (ref) => AuthRepositoryImpl(
      ref.watch(dioProvider), ref.watch(tokenStorageProvider)),
);

class AuthRepositoryImpl implements AuthRepository {
  AuthRepositoryImpl(this._dio, this._storage);

  final Dio _dio;
  final TokenStorage _storage;

  Future<AuthUser> _session(Future<Response<Map<String, dynamic>>> call) async {
    try {
      final res = await call;
      final d = res.data!;
      await _storage.write(
          Tokens(d['accessToken'] as String, d['refreshToken'] as String));
      return AuthUser.fromJson(d['user'] as Map<String, dynamic>);
    } catch (e) {
      throw toApiException(e);
    }
  }

  @override
  Future<AuthUser> login(String identifier, String password) => _session(
        _dio.post<Map<String, dynamic>>(
          '/auth/login',
          data: {'identifier': identifier.trim(), 'password': password},
          options: publicOptions(),
        ),
      );

  @override
  Future<AuthUser> register({
    required String email,
    required String username,
    required String password,
    required String birthDate,
  }) =>
      _session(
        _dio.post<Map<String, dynamic>>(
          '/auth/register',
          data: {
            'email': email.trim(),
            'username': username.trim().toLowerCase(),
            'password': password,
            'acceptTerms': true,
            'birthDate': birthDate,
          },
          options: publicOptions(),
        ),
      );

  @override
  Future<AuthUser> socialLogin(String provider, String idToken,
          {bool acceptTerms = false, String? birthDate}) =>
      _session(
        _dio.post<Map<String, dynamic>>(
          '/auth/$provider',
          data: {
            'idToken': idToken,
            if (acceptTerms) 'acceptTerms': true,
            if (birthDate != null) 'birthDate': birthDate,
          },
          options: publicOptions(),
        ),
      );

  @override
  Future<AuthUser?> restore() async {
    if (await _storage.read() == null) return null;
    try {
      final res = await _dio.get<Map<String, dynamic>>('/auth/me');
      return AuthUser.fromJson(res.data!);
    } on DioException catch (e) {
      // Sin red conservamos los tokens y dejamos pasar el error; si fue 401 el interceptor ya limpió.
      final err = toApiException(e);
      if (err.isNetwork) throw err;
      return null;
    }
  }

  @override
  Future<void> logout() async {
    final t = await _storage.read();
    await _storage.clear();
    if (t == null) return;
    try {
      await _dio.post<void>(
        '/auth/logout',
        data: {'refreshToken': t.refresh},
        options: publicOptions(),
      );
    } catch (_) {
      // El cierre local ya ocurrió; si el servidor no responde, el token expirará solo.
    }
  }
}

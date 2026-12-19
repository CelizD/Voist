import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../data/auth_repository_impl.dart';
import '../data/social_sign_in.dart';
import '../domain/auth.dart';

/// Estado de sesión: `loading` al restaurar, `data(null)` sin sesión, `data(user)` con sesión.
final authControllerProvider =
    AsyncNotifierProvider<AuthController, AuthUser?>(AuthController.new);

class AuthController extends AsyncNotifier<AuthUser?> {
  @override
  Future<AuthUser?> build() async {
    try {
      return await ref.read(authRepositoryProvider).restore();
    } catch (_) {
      return null; // sin red al abrir: se pide iniciar sesión de nuevo
    }
  }

  AuthRepository get _repo => ref.read(authRepositoryProvider);

  /// Lanza [ApiException] si falla; el estado no cambia para que la pantalla muestre el error.
  Future<void> login(String identifier, String password) async {
    final user = await _repo.login(identifier, password);
    state = AsyncData(user);
  }

  Future<void> register({
    required String email,
    required String username,
    required String password,
    required String birthDate,
  }) async {
    final user = await _repo.register(
        email: email,
        username: username,
        password: password,
        birthDate: birthDate);
    state = AsyncData(user);
  }

  /// Entra con Google o Apple. Devuelve `false` si la persona canceló. Una cuenta nueva exige aceptar
  /// los términos y dar la fecha de nacimiento: se llama a [confirmSignup], que devuelve esa fecha
  /// (`YYYY-MM-DD`) si la persona acepta, o `null` si cancela (y entonces tampoco entra).
  Future<bool> socialLogin(SocialProvider provider,
      {required Future<String?> Function() confirmSignup}) async {
    final token = await ref.read(socialSignInProvider).idToken(provider);
    if (token == null) return false;
    try {
      state = AsyncData(await _repo.socialLogin(provider.path, token));
      return true;
    } on ApiException catch (e) {
      if (e.code != 'TERMS_REQUIRED' && e.code != 'BIRTHDATE_REQUIRED') {
        rethrow;
      }
      final birthDate = await confirmSignup();
      if (birthDate == null) return false;
      state = AsyncData(await _repo.socialLogin(provider.path, token,
          acceptTerms: true, birthDate: birthDate));
      return true;
    }
  }

  Future<void> logout() async {
    await _repo.logout();
    state = const AsyncData(null);
  }

  /// El interceptor no pudo renovar la sesión.
  void expire() => state = const AsyncData(null);
}

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../data/auth_repository_impl.dart';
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
  }) async {
    final user = await _repo.register(
        email: email, username: username, password: password);
    state = AsyncData(user);
  }

  Future<void> logout() async {
    await _repo.logout();
    state = const AsyncData(null);
  }

  /// El interceptor no pudo renovar la sesión.
  void expire() => state = const AsyncData(null);
}

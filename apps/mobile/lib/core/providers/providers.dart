import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../features/auth/presentation/auth_controller.dart';
import '../config/config.dart';
import '../network/api_client.dart';
import '../storage/token_storage.dart';

final tokenStorageProvider =
    Provider<TokenStorage>((ref) => SecureTokenStorage());

/// Cliente HTTP autenticado. La lectura del controlador de sesión es perezosa (dentro del
/// callback) para evitar una dependencia circular con el repositorio de auth.
final dioProvider = Provider<Dio>((ref) {
  return createApiDio(
    baseUrl: apiBaseUrl,
    storage: ref.watch(tokenStorageProvider),
    onSessionExpired: () => ref.read(authControllerProvider.notifier).expire(),
  );
});

/// Cliente sin credenciales ni interceptores, para URLs firmadas de almacenamiento.
final plainDioProvider = Provider<Dio>((ref) => Dio());

import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:google_sign_in/google_sign_in.dart';
import 'package:sign_in_with_apple/sign_in_with_apple.dart';

import '../../../core/config/config.dart';
import '../../../core/network/api_client.dart';

enum SocialProvider {
  google('Google', 'google'),
  apple('Apple', 'apple');

  const SocialProvider(this.label, this.path);

  final String label;

  /// Ruta del servidor: `POST /auth/<path>`.
  final String path;
}

/// Obtiene el `id_token` OIDC del proveedor en el dispositivo; el servidor lo verifica.
abstract class SocialSignIn {
  /// Proveedores que se pueden ofrecer en este dispositivo y con esta configuración.
  Future<Set<SocialProvider>> available();

  /// `null` si la persona cancela. Lanza [ApiException] si falla.
  Future<String?> idToken(SocialProvider provider);
}

class PlatformSocialSignIn implements SocialSignIn {
  Future<void>? _googleInit;

  Future<void> _initGoogle() =>
      _googleInit ??= GoogleSignIn.instance.initialize(
        serverClientId: googleServerClientId,
        clientId: googleIosClientId.isEmpty ? null : googleIosClientId,
      );

  bool get _appleWebConfigured =>
      appleServiceId.isNotEmpty && appleRedirectUri.isNotEmpty;

  @override
  Future<Set<SocialProvider>> available() async {
    final out = <SocialProvider>{};
    // Sin el ID de cliente web el token no llevaría la audiencia que el servidor acepta.
    if (googleServerClientId.isNotEmpty) out.add(SocialProvider.google);
    try {
      if ((Platform.isIOS || Platform.isMacOS) ||
          (_appleWebConfigured && await SignInWithApple.isAvailable())) {
        out.add(SocialProvider.apple);
      }
    } catch (_) {}
    return out;
  }

  @override
  Future<String?> idToken(SocialProvider provider) async {
    try {
      switch (provider) {
        case SocialProvider.google:
          await _initGoogle();
          final account = await GoogleSignIn.instance.authenticate();
          return account.authentication.idToken ??
              (throw const ApiException('Google no entregó un token'));
        case SocialProvider.apple:
          final c = await SignInWithApple.getAppleIDCredential(
            scopes: [
              AppleIDAuthorizationScopes.email,
              AppleIDAuthorizationScopes.fullName,
            ],
            webAuthenticationOptions: _appleWebConfigured
                ? WebAuthenticationOptions(
                    clientId: appleServiceId,
                    redirectUri: Uri.parse(appleRedirectUri))
                : null,
          );
          return c.identityToken ??
              (throw const ApiException('Apple no entregó un token'));
      }
    } on GoogleSignInException catch (e) {
      if (e.code == GoogleSignInExceptionCode.canceled ||
          e.code == GoogleSignInExceptionCode.interrupted) {
        return null;
      }
      throw ApiException(
          'No se pudo iniciar sesión con Google (${e.code.name})');
    } on SignInWithAppleAuthorizationException catch (e) {
      if (e.code == AuthorizationErrorCode.canceled) return null;
      throw const ApiException('No se pudo iniciar sesión con Apple');
    }
  }
}

final socialSignInProvider =
    Provider<SocialSignIn>((ref) => PlatformSocialSignIn());

/// Qué botones mostrar; se resuelve una vez al abrir la pantalla.
final socialProvidersProvider = FutureProvider<Set<SocialProvider>>(
    (ref) => ref.watch(socialSignInProvider).available());

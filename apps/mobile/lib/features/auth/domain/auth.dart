class AuthUser {
  const AuthUser({
    required this.id,
    required this.username,
    required this.role,
    required this.emailVerified,
  });

  factory AuthUser.fromJson(Map<String, dynamic> j) => AuthUser(
        id: j['id'] as String,
        username: j['username'] as String,
        role: j['role'] as String? ?? 'USER',
        emailVerified: j['emailVerified'] as bool? ?? false,
      );

  final String id;
  final String username;
  final String role;
  final bool emailVerified;
}

abstract class AuthRepository {
  Future<AuthUser> login(String identifier, String password);
  Future<AuthUser> register({
    required String email,
    required String username,
    required String password,
    required String birthDate,
  });

  /// Entra con el `id_token` de Google/Apple. Lanza [ApiException] con código `TERMS_REQUIRED`
  /// si la cuenta es nueva y aún no se aceptaron los términos, y `BIRTHDATE_REQUIRED` si falta la fecha.
  Future<AuthUser> socialLogin(String provider, String idToken,
      {bool acceptTerms = false, String? birthDate});

  /// Usuario de la sesión guardada, o `null` si no hay sesión válida.
  Future<AuthUser?> restore();
  Future<void> logout();
}

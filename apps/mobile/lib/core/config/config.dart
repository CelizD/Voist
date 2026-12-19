/// Entorno de ejecución (F00.05): `--dart-define=APP_ENV=dev|staging|prod` (por defecto `dev`).
/// Los archivos `env/*.json` los fijan juntos con `--dart-define-from-file=env/dev.json`.
enum AppEnv {
  dev,
  staging,
  prod;

  static AppEnv parse(String? v) => switch (v) {
        'prod' || 'production' => prod,
        'staging' || 'test' => staging,
        _ => dev,
      };

  /// Etiqueta de la cinta que se pinta en la esquina (nada en producción).
  String? get ribbon => switch (this) {
        dev => 'DEV',
        staging => 'TEST',
        prod => null,
      };
}

final AppEnv appEnv = AppEnv.parse(const String.fromEnvironment('APP_ENV'));

const String _devApiUrl = 'http://10.0.2.2:3000/v1';

/// URL base de la API de un entorno. `API_BASE_URL` manda; en dev hay un valor por defecto
/// (en el emulador de Android `10.0.2.2` es el equipo anfitrión). En staging y prod es obligatoria
/// y debe ser https: así un build de producción nunca apunta por error a un servidor local.
String resolveApiBaseUrl(AppEnv env, String override) {
  final url = override.trim();
  if (url.isEmpty) {
    if (env == AppEnv.dev) return _devApiUrl;
    throw StateError('Falta API_BASE_URL para el entorno ${env.name}. '
        'Usa --dart-define-from-file=env/${env.name}.json');
  }
  if (env != AppEnv.dev && !url.startsWith('https://')) {
    throw StateError('API_BASE_URL debe ser https en ${env.name}: $url');
  }
  return url.endsWith('/') ? url.substring(0, url.length - 1) : url;
}

/// URL base de la API (ver [resolveApiBaseUrl]). Falla al arrancar si el entorno está mal configurado.
final String apiBaseUrl =
    resolveApiBaseUrl(appEnv, const String.fromEnvironment('API_BASE_URL'));

/// Límite de grabación de una publicación (Plan Maestro, pág. 49). El servidor lo vuelve a validar.
const Duration maxRecording = Duration(minutes: 5);

/// Límite de la bio de voz (30 s).
const Duration maxVoiceBio = Duration(seconds: 30);

/// Inicio de sesión con Google: ID de cliente **web** de Google Cloud (el que el servidor lista en
/// `GOOGLE_CLIENT_IDS`); sin él el botón no se muestra. `--dart-define=GOOGLE_SERVER_CLIENT_ID=...`
const String googleServerClientId =
    String.fromEnvironment('GOOGLE_SERVER_CLIENT_ID');

/// ID de cliente de iOS de Google (opcional en Android). `--dart-define=GOOGLE_IOS_CLIENT_ID=...`
const String googleIosClientId = String.fromEnvironment('GOOGLE_IOS_CLIENT_ID');

/// Apple en Android/web necesita un Services ID y una URL de retorno con dominio propio; en iOS
/// funciona nativo con el Bundle ID. `--dart-define=APPLE_SERVICE_ID=... --dart-define=APPLE_REDIRECT_URI=...`
const String appleServiceId = String.fromEnvironment('APPLE_SERVICE_ID');
const String appleRedirectUri = String.fromEnvironment('APPLE_REDIRECT_URI');

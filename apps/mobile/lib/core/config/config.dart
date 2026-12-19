/// URL base de la API. En el emulador de Android `10.0.2.2` apunta al equipo anfitrión.
/// Se cambia con `--dart-define=API_BASE_URL=https://api.tu-dominio.com/v1`.
const String apiBaseUrl = String.fromEnvironment(
  'API_BASE_URL',
  defaultValue: 'http://10.0.2.2:3000/v1',
);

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

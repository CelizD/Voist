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

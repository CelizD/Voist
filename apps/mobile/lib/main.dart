import 'package:audio_service/audio_service.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'app/app.dart';
import 'core/observability/error_reporter.dart';
import 'features/playback/data/audio_engine.dart';
import 'features/playback/data/audio_handler.dart';
import 'features/playback/presentation/player_controller.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // F00.07: errores inesperados a Sentry si hay SENTRY_DSN (si no, nada sale del móvil).
  installGlobalErrorHandlers(await buildErrorReporter());
  // Un único manejador de audio para toda la app: mantiene la notificación y la pantalla
  // de bloqueo mientras suena una publicación con la app en segundo plano.
  final handler = await AudioService.init(
    builder: VoistAudioHandler.new,
    config: const AudioServiceConfig(
      androidNotificationChannelId: 'app.voist.audio',
      androidNotificationChannelName: 'Reproducción',
      androidStopForegroundOnPause: true,
      fastForwardInterval: Duration(seconds: skipStep),
      rewindInterval: Duration(seconds: skipStep),
    ),
  );
  final container = ProviderContainer(
    overrides: [audioHandlerProvider.overrideWithValue(handler)],
  );
  container.read(
      remoteRouterProvider); // órdenes de la notificación y los auriculares
  runApp(
      UncontrolledProviderScope(container: container, child: const VoistApp()));
}

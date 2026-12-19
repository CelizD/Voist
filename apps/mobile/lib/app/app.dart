import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../core/config/config.dart';
import '../core/theme/app_theme.dart';
import '../features/notifications/data/push_registration.dart';
import 'router.dart';

/// Cinta en la esquina superior con el nombre del entorno (nada en prod).
class EnvRibbon extends StatelessWidget {
  const EnvRibbon({super.key, required this.env, required this.child});

  final AppEnv env;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final label = env.ribbon;
    if (label == null) return child;
    return Banner(
      message: label,
      location: BannerLocation.topEnd,
      color:
          env == AppEnv.dev ? const Color(0xFF2E7D32) : const Color(0xFFEF6C00),
      child: child,
    );
  }
}

class VoistApp extends ConsumerWidget {
  const VoistApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.watch(pushRegistrationProvider); // token push según la sesión
    ref.watch(
        pushOpenBinderProvider); // abre lo que toca la persona en una notificación
    return MaterialApp.router(
      title: 'voist.',
      debugShowCheckedModeBanner: false, // la cinta DEV/TEST ocupa su lugar
      theme: AppTheme.light,
      darkTheme: AppTheme.dark,
      themeMode: ThemeMode.system,
      routerConfig: ref.watch(routerProvider),
      // Cinta DEV/TEST para no confundir los entornos; en producción no se pinta nada.
      builder: (context, child) => EnvRibbon(env: appEnv, child: child!),
    );
  }
}

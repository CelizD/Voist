import 'package:material_ui/material_ui.dart';

/// Colores base tomados del Plan Maestro (violeta Voist sobre fondo oscuro).
class AppTheme {
  static const Color seed = Color(0xFF6C4FD6);

  static ThemeData get light => ThemeData(
        useMaterial3: true,
        colorScheme: ColorScheme.fromSeed(seedColor: seed),
      );

  static ThemeData get dark => ThemeData(
        useMaterial3: true,
        colorScheme: ColorScheme.fromSeed(
          seedColor: seed,
          brightness: Brightness.dark,
        ),
      );
}

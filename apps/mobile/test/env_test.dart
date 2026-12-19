import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:voist/app/app.dart';
import 'package:voist/core/config/config.dart';

void main() {
  group('AppEnv', () {
    test('se interpreta con valores por defecto seguros', () {
      expect(AppEnv.parse(null), AppEnv.dev);
      expect(AppEnv.parse(''), AppEnv.dev);
      expect(AppEnv.parse('prod'), AppEnv.prod);
      expect(AppEnv.parse('production'), AppEnv.prod);
      expect(AppEnv.parse('staging'), AppEnv.staging);
      expect(AppEnv.parse('test'), AppEnv.staging);
      expect(AppEnv.parse('lo-que-sea'), AppEnv.dev);
    });

    test('solo producción va sin cinta', () {
      expect(AppEnv.dev.ribbon, 'DEV');
      expect(AppEnv.staging.ribbon, 'TEST');
      expect(AppEnv.prod.ribbon, isNull);
    });
  });

  group('resolveApiBaseUrl', () {
    test('dev tiene valor por defecto y acepta http', () {
      expect(resolveApiBaseUrl(AppEnv.dev, ''), 'http://10.0.2.2:3000/v1');
      expect(resolveApiBaseUrl(AppEnv.dev, 'http://192.168.1.5:3000/v1'),
          'http://192.168.1.5:3000/v1');
    });

    test('staging y prod exigen la URL y que sea https', () {
      for (final e in [AppEnv.staging, AppEnv.prod]) {
        expect(() => resolveApiBaseUrl(e, ''), throwsStateError);
        expect(() => resolveApiBaseUrl(e, 'http://x.com/v1'), throwsStateError);
        expect(resolveApiBaseUrl(e, 'https://api.x.com/v1/'),
            'https://api.x.com/v1'); // sin barra final
      }
    });
  });

  group('EnvRibbon', () {
    Future<void> pump(WidgetTester t, AppEnv env) => t.pumpWidget(MaterialApp(
        debugShowCheckedModeBanner: false,
        home: EnvRibbon(env: env, child: const Text('contenido'))));

    testWidgets('dev y test pintan la cinta', (t) async {
      await pump(t, AppEnv.dev);
      expect(find.byType(Banner), findsOneWidget);
      await pump(t, AppEnv.staging);
      expect(find.byType(Banner), findsOneWidget);
      expect(find.text('contenido'), findsOneWidget);
    });

    testWidgets('prod no pinta nada', (t) async {
      await pump(t, AppEnv.prod);
      expect(find.byType(Banner), findsNothing);
      expect(find.text('contenido'), findsOneWidget);
    });
  });
}

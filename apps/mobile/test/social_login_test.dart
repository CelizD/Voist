import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:voist/app/app.dart';
import 'package:voist/core/network/api_client.dart';
import 'package:voist/features/auth/data/auth_repository_impl.dart';
import 'package:voist/features/auth/data/social_sign_in.dart';
import 'package:voist/features/feed/data/feed_repository.dart';
import 'package:voist/features/posts/data/posts_repository_impl.dart';
import 'package:voist/features/profile/data/profile_repository_impl.dart';

import 'support/fakes.dart';

class FakeSocial implements SocialSignIn {
  FakeSocial(this.providers);

  final Set<SocialProvider> providers;
  String? token = 'id-token-de-prueba-123456';
  Object? error;
  final asked = <SocialProvider>[];

  @override
  Future<Set<SocialProvider>> available() async => providers;

  @override
  Future<String?> idToken(SocialProvider provider) async {
    asked.add(provider);
    if (error != null) throw error!;
    return token;
  }
}

Future<void> pump(WidgetTester t, FakeAuthRepository auth, FakeSocial social,
    {String? goTo}) async {
  final c = ProviderContainer(overrides: [
    authRepositoryProvider.overrideWithValue(auth),
    socialSignInProvider.overrideWithValue(social),
    profileRepositoryProvider.overrideWithValue(
        FakeProfileRepository(profileJson(username: 'ana', isSelf: true))),
    postsRepositoryProvider.overrideWithValue(FakePostsRepository()),
    feedRepositoryProvider.overrideWithValue(FakeFeedRepository()),
  ]);
  addTearDown(c.dispose);
  await t.pumpWidget(
      UncontrolledProviderScope(container: c, child: const VoistApp()));
  await t.pumpAndSettle();
}

void main() {
  test('cada proveedor usa su ruta del servidor', () {
    expect(SocialProvider.google.path, 'google');
    expect(SocialProvider.apple.path, 'apple');
  });

  testWidgets('sin proveedores configurados no se muestra ningún botón',
      (t) async {
    await pump(t, FakeAuthRepository(), FakeSocial({}));
    expect(find.byKey(const Key('social-google')), findsNothing);
    expect(find.byKey(const Key('social-apple')), findsNothing);
  });

  testWidgets('solo aparecen los proveedores disponibles', (t) async {
    await pump(t, FakeAuthRepository(), FakeSocial({SocialProvider.google}));
    expect(find.byKey(const Key('social-google')), findsOneWidget);
    expect(find.byKey(const Key('social-apple')), findsNothing);
  });

  testWidgets('Google con una cuenta existente entra con el id_token',
      (t) async {
    final auth = FakeAuthRepository();
    final social = FakeSocial({SocialProvider.google, SocialProvider.apple});
    await pump(t, auth, social);
    await t.tap(find.byKey(const Key('social-google')));
    await t.pumpAndSettle();
    expect(auth.socialCalls, ['google:id-token-de-prueba-123456']);
    expect(auth.lastAcceptTerms, isFalse);
    expect(find.text('Siguiendo'), findsOneWidget); // ya dentro
  });

  testWidgets('Apple usa su propia ruta', (t) async {
    final auth = FakeAuthRepository();
    await pump(t, auth, FakeSocial({SocialProvider.apple}));
    await t.tap(find.byKey(const Key('social-apple')));
    await t.pumpAndSettle();
    expect(auth.socialCalls.single, startsWith('apple:'));
  });

  testWidgets('cancelar en el proveedor no hace nada ni muestra error',
      (t) async {
    final auth = FakeAuthRepository();
    final social = FakeSocial({SocialProvider.google})..token = null;
    await pump(t, auth, social);
    await t.tap(find.byKey(const Key('social-google')));
    await t.pumpAndSettle();
    expect(auth.socialCalls, isEmpty);
    expect(find.byKey(const Key('error-text')), findsNothing);
    expect(find.text('Inicia sesión'), findsOneWidget);
  });

  testWidgets('cuenta nueva: pide aceptar los términos y reintenta con ellos',
      (t) async {
    final auth = FakeAuthRepository()..needsTerms = true;
    await pump(t, auth, FakeSocial({SocialProvider.google}));
    await t.tap(find.byKey(const Key('social-google')));
    // El indicador de carga sigue girando mientras el diálogo está abierto.
    await t.pump();
    await t.pump(const Duration(milliseconds: 400));
    expect(find.text('Crear cuenta con Google'), findsOneWidget);
    await t.enterText(find.byKey(const Key('social-birth')), '17/05/1990');
    await t.tap(find.byKey(const Key('social-terms-accept')));
    await t.pumpAndSettle();
    expect(auth.socialCalls.length, 2);
    expect(auth.lastAcceptTerms, isTrue);
    expect(auth.lastBirthDate, '1990-05-17');
    expect(find.text('Siguiendo'), findsOneWidget);
  });

  testWidgets('cuenta nueva: si no acepta los términos no se crea nada',
      (t) async {
    final auth = FakeAuthRepository()..needsTerms = true;
    await pump(t, auth, FakeSocial({SocialProvider.google}));
    await t.tap(find.byKey(const Key('social-google')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 400));
    await t.tap(find.byKey(const Key('social-terms-cancel')));
    await t.pumpAndSettle();
    expect(auth.socialCalls.length, 1);
    expect(find.text('Inicia sesión'), findsOneWidget);
  });

  testWidgets('servidor sin el proveedor configurado (501): mensaje claro',
      (t) async {
    final auth = FakeAuthRepository()
      ..socialError = const ApiException('x', status: 501);
    await pump(t, auth, FakeSocial({SocialProvider.google}));
    await t.tap(find.byKey(const Key('social-google')));
    await t.pumpAndSettle();
    expect(find.text('El inicio de sesión con Google aún no está disponible'),
        findsOneWidget);
  });

  testWidgets('token rechazado o fallo del proveedor se muestra', (t) async {
    final auth = FakeAuthRepository()
      ..socialError =
          const ApiException('Token del proveedor inválido', status: 401);
    await pump(t, auth, FakeSocial({SocialProvider.apple}));
    await t.tap(find.byKey(const Key('social-apple')));
    await t.pumpAndSettle();
    expect(find.text('Token del proveedor inválido'), findsOneWidget);

    final social = FakeSocial({SocialProvider.google})
      ..error = const ApiException('No se pudo iniciar sesión con Google');
    await pump(t, FakeAuthRepository(), social);
    await t.tap(find.byKey(const Key('social-google')));
    await t.pumpAndSettle();
    expect(find.text('No se pudo iniciar sesión con Google'), findsOneWidget);
  });

  testWidgets('también está en la pantalla de crear cuenta', (t) async {
    await pump(t, FakeAuthRepository(), FakeSocial({SocialProvider.google}));
    await t.tap(find.text('Crear cuenta'));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('reg-submit')), findsOneWidget);
    expect(find.byKey(const Key('social-google')), findsOneWidget);
  });
}

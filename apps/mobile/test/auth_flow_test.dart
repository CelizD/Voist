import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:voist/app/app.dart';
import 'package:voist/core/network/api_client.dart';
import 'package:voist/features/auth/data/auth_repository_impl.dart';
import 'package:voist/features/auth/presentation/auth_controller.dart';
import 'package:voist/features/feed/data/feed_repository.dart';
import 'package:voist/features/posts/data/posts_repository_impl.dart';
import 'package:voist/features/profile/data/profile_repository_impl.dart';

import 'support/fakes.dart';

Future<ProviderContainer> pumpApp(
    WidgetTester tester, FakeAuthRepository auth) async {
  final profiles =
      FakeProfileRepository(profileJson(username: 'ana', isSelf: true));
  final container = ProviderContainer(overrides: [
    authRepositoryProvider.overrideWithValue(auth),
    profileRepositoryProvider.overrideWithValue(profiles),
    postsRepositoryProvider.overrideWithValue(FakePostsRepository()),
    feedRepositoryProvider.overrideWithValue(FakeFeedRepository()),
  ]);
  addTearDown(container.dispose);
  await tester.pumpWidget(
      UncontrolledProviderScope(container: container, child: const VoistApp()));
  await tester.pumpAndSettle();
  return container;
}

void main() {
  testWidgets('sin sesión guardada muestra el inicio de sesión',
      (tester) async {
    await pumpApp(tester, FakeAuthRepository());
    expect(find.text('Inicia sesión'), findsOneWidget);
    expect(find.byKey(const Key('login-submit')), findsOneWidget);
  });

  testWidgets('con sesión guardada entra directo a la app', (tester) async {
    await pumpApp(tester, FakeAuthRepository(restored: ana));
    expect(find.text('Siguiendo'), findsOneWidget);
    expect(find.text('Inicia sesión'), findsNothing);
  });

  testWidgets('valida los campos antes de llamar al servidor', (tester) async {
    final repo = FakeAuthRepository();
    await pumpApp(tester, repo);
    await tester.tap(find.byKey(const Key('login-submit')));
    await tester.pump();
    expect(find.text('Escribe tu correo o usuario'), findsOneWidget);
    expect(find.text('Escribe tu contraseña'), findsOneWidget);
    expect(repo.logins, 0);
  });

  testWidgets('login correcto lleva al inicio', (tester) async {
    final repo = FakeAuthRepository();
    await pumpApp(tester, repo);
    await tester.enterText(find.byKey(const Key('login-id')), 'ana');
    await tester.enterText(
        find.byKey(const Key('login-password')), 'secreto123');
    await tester.tap(find.byKey(const Key('login-submit')));
    await tester.pumpAndSettle();
    expect(repo.logins, 1);
    expect(find.text('Siguiendo'), findsOneWidget);
  });

  testWidgets('login fallido muestra el error del servidor y no entra',
      (tester) async {
    final repo = FakeAuthRepository()
      ..loginError = const ApiException('Credenciales inválidas', status: 401);
    await pumpApp(tester, repo);
    await tester.enterText(find.byKey(const Key('login-id')), 'ana');
    await tester.enterText(find.byKey(const Key('login-password')), 'mala');
    await tester.tap(find.byKey(const Key('login-submit')));
    await tester.pumpAndSettle();
    expect(find.text('Credenciales inválidas'), findsOneWidget);
    expect(find.text('Inicia sesión'), findsOneWidget);
  });

  testWidgets('el registro exige aceptar los términos', (tester) async {
    final repo = FakeAuthRepository();
    await pumpApp(tester, repo);
    await tester.tap(find.text('Crear cuenta'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('reg-email')), 'ana@test.com');
    await tester.enterText(find.byKey(const Key('reg-username')), 'Ana_01');
    await tester.enterText(find.byKey(const Key('reg-password')), 'secreto123');
    await tester.enterText(find.byKey(const Key('reg-birth')), '17/05/1990');
    await tester.ensureVisible(find.byKey(const Key('reg-submit')));
    await tester.tap(find.byKey(const Key('reg-submit')));
    await tester.pump();
    expect(find.textContaining('aceptar los términos'), findsWidgets);
    expect(repo.registers, 0);

    await tester.tap(find.byKey(const Key('reg-terms')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('reg-submit')));
    await tester.pumpAndSettle();
    expect(repo.registers, 1);
    expect(repo.lastRegister, {
      'email': 'ana@test.com',
      'username': 'Ana_01',
      'password': 'secreto123',
      'birthDate': '1990-05-17',
    });
    expect(find.text('Siguiendo'), findsOneWidget);
  });

  testWidgets('el registro valida correo, usuario y contraseña',
      (tester) async {
    final repo = FakeAuthRepository();
    await pumpApp(tester, repo);
    await tester.tap(find.text('Crear cuenta'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('reg-email')), 'no-es-correo');
    await tester.enterText(find.byKey(const Key('reg-username')), 'a b');
    await tester.enterText(find.byKey(const Key('reg-password')), 'corta');
    await tester.ensureVisible(find.byKey(const Key('reg-submit')));
    await tester.tap(find.byKey(const Key('reg-submit')));
    await tester.pump();
    expect(find.text('Correo no válido'), findsOneWidget);
    expect(find.text('Usuario no válido'), findsOneWidget);
    expect(find.text('Mínimo 8 caracteres'), findsOneWidget);
    expect(repo.registers, 0);
  });

  testWidgets('si la sesión expira, la app vuelve al inicio de sesión',
      (tester) async {
    final container = await pumpApp(tester, FakeAuthRepository(restored: ana));
    expect(find.text('Siguiendo'), findsOneWidget);
    container.read(authControllerProvider.notifier).expire();
    await tester.pumpAndSettle();
    expect(find.text('Inicia sesión'), findsOneWidget);
  });

  testWidgets('cerrar sesión desde el perfil vuelve al inicio de sesión',
      (tester) async {
    final repo = FakeAuthRepository(restored: ana);
    await pumpApp(tester, repo);
    await tester.tap(find.text('Perfil'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('logout')));
    await tester.pumpAndSettle();
    expect(repo.logouts, 1);
    expect(find.text('Inicia sesión'), findsOneWidget);
  });
}

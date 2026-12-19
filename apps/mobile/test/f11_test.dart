import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:voist/app/app.dart';
import 'package:voist/app/router.dart';
import 'package:voist/core/navigation/deep_links.dart';
import 'package:voist/core/network/api_client.dart';
import 'package:voist/features/auth/data/auth_repository_impl.dart';
import 'package:voist/features/auth/data/social_sign_in.dart';
import 'package:voist/features/auth/domain/birth_date.dart';
import 'package:voist/features/feed/data/feed_repository.dart';
import 'package:voist/features/notifications/data/notifications_repository_impl.dart';
import 'package:voist/features/notifications/domain/notifications.dart';
import 'package:voist/features/policies/data/policies_repository_impl.dart';
import 'package:voist/features/policies/domain/policies.dart';
import 'package:voist/features/posts/data/posts_repository_impl.dart';
import 'package:voist/features/profile/data/profile_repository_impl.dart';
import 'package:voist/features/sanctions/data/sanctions_repository_impl.dart';
import 'package:voist/features/sanctions/domain/sanctions.dart';

import 'notifications_test.dart' show FakeNotifications;
import 'social_login_test.dart' show FakeSocial;
import 'support/fakes.dart';

Map<String, dynamic> sanctionJson(String id,
        {String type = 'WARNING',
        bool active = false,
        bool appealable = true,
        String? appeal,
        bool revoked = false,
        String? expiresAt}) =>
    {
      'id': id,
      'type': type,
      'reason': 'acoso en un audio',
      'createdAt': DateTime.now().toUtc().toIso8601String(),
      'expiresAt': expiresAt,
      'revokedAt': revoked ? DateTime.now().toUtc().toIso8601String() : null,
      'active': active,
      'appealable': appealable,
      'appeal': appeal == null ? null : {'id': 'a1', 'status': appeal},
    };

class FakeSanctions implements SanctionsRepository {
  List<Map<String, dynamic>> items = [];
  final appeals = <String>[];
  AppealCredentials? usedCredentials;
  Object? appealError;

  List<Sanction> get _all => items.map(Sanction.fromJson).toList();

  @override
  Future<List<Sanction>> mine() async => _all;

  @override
  Future<List<Sanction>> withCredentials(AppealCredentials c) async {
    usedCredentials = c;
    return _all;
  }

  @override
  Future<void> appeal(String sanctionId, String message) async {
    if (appealError != null) throw appealError!;
    appeals.add('$sanctionId|$message');
    items = [
      for (final j in items)
        if (j['id'] == sanctionId)
          {
            ...j,
            'appealable': false,
            'appeal': {'id': 'a1', 'status': 'OPEN'}
          }
        else
          j
    ];
  }

  @override
  Future<void> appealWithCredentials(
      AppealCredentials c, String sanctionId, String message) async {
    usedCredentials = c;
    await appeal(sanctionId, message);
  }
}

class FakePolicies implements PoliciesRepository {
  @override
  Future<CommunityPolicies> community() async => const CommunityPolicies(
        '2026-12-19',
        [PolicySection('respect', 'Respeto', 'No se permite el acoso.')],
        13,
      );
}

Future<ProviderContainer> pump(
  WidgetTester t, {
  FakeAuthRepository? auth,
  FakeSanctions? sanctions,
  FakeNotifications? notifications,
  FakeSocial? social,
}) async {
  t.view.physicalSize = const Size(800, 1800);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
  final c = ProviderContainer(overrides: [
    authRepositoryProvider.overrideWithValue(auth ?? FakeAuthRepository()),
    sanctionsRepositoryProvider.overrideWithValue(sanctions ?? FakeSanctions()),
    policiesRepositoryProvider.overrideWithValue(FakePolicies()),
    notificationsRepositoryProvider
        .overrideWithValue(notifications ?? FakeNotifications()),
    socialSignInProvider.overrideWithValue(social ?? FakeSocial({})),
    profileRepositoryProvider.overrideWithValue(
        FakeProfileRepository(profileJson(username: 'ana', isSelf: true))),
    postsRepositoryProvider.overrideWithValue(FakePostsRepository()),
    feedRepositoryProvider.overrideWithValue(FakeFeedRepository()),
  ]);
  addTearDown(c.dispose);
  await t.pumpWidget(
      UncontrolledProviderScope(container: c, child: const VoistApp()));
  await t.pumpAndSettle();
  return c;
}

Future<void> login(WidgetTester t) async {
  await t.enterText(find.byKey(const Key('login-id')), 'troll');
  await t.enterText(find.byKey(const Key('login-password')), 'secreto123');
  await t.tap(find.byKey(const Key('login-submit')));
  await t.pumpAndSettle();
}

void main() {
  group('fecha de nacimiento', () {
    final now = DateTime(2026, 12, 19);
    test('formato y fechas imposibles', () {
      expect(validateBirthDate('', now: now), isNotNull);
      expect(validateBirthDate('1990-05-17', now: now), isNotNull);
      expect(validateBirthDate('31/02/2000', now: now), isNotNull);
      expect(validateBirthDate('17/05/2999', now: now), contains('no válida'));
      expect(validateBirthDate('17/05/1800', now: now), contains('no válida'));
      expect(validateBirthDate(' 7/5/1990 ', now: now), isNull);
    });

    test('la edad mínima se cumple el día del cumpleaños, no antes', () {
      expect(
          validateBirthDate('19/12/2013', now: now), isNull); // cumple 13 hoy
      expect(validateBirthDate('20/12/2013', now: now),
          contains('al menos $minAge años')); // mañana
      expect(validateBirthDate('19/12/2014', now: now), isNotNull);
      // Cumpleaños en un mes que aún no llegó.
      expect(validateBirthDate('15/06/2013', now: DateTime(2026, 3, 10)),
          contains('al menos'));
      expect(
          validateBirthDate('15/06/2013', now: DateTime(2026, 6, 15)), isNull);
    });

    test('se manda a la API como YYYY-MM-DD', () {
      expect(birthDateToApi(parseBirthDate('7/5/1990')!), '1990-05-07');
    });
  });

  test('el enlace /sanctions se acepta y no admite más segmentos', () {
    expect(DeepLinks.resolve('/sanctions'), '/sanctions');
    expect(DeepLinks.resolve('https://voist.app/sanctions'), '/sanctions');
    expect(DeepLinks.resolve('/sanctions/otra'), isNull);
  });

  testWidgets('registro: menor de la edad mínima no llega a la red', (t) async {
    final auth = FakeAuthRepository();
    await pump(t, auth: auth);
    await t.tap(find.text('Crear cuenta'));
    await t.pumpAndSettle();
    await t.enterText(find.byKey(const Key('reg-email')), 'ana@test.com');
    await t.enterText(find.byKey(const Key('reg-username')), 'ana_01');
    await t.enterText(find.byKey(const Key('reg-password')), 'secreto123');
    final y = DateTime.now().year - 10;
    await t.enterText(find.byKey(const Key('reg-birth')), '01/01/$y');
    await t.tap(find.byKey(const Key('reg-terms')));
    await t.tap(find.byKey(const Key('reg-submit')));
    await t.pumpAndSettle();
    expect(find.textContaining('al menos 13 años'), findsOneWidget);
    expect(auth.registers, 0);
  });

  testWidgets('registro: el servidor puede rechazar por edad y se muestra',
      (t) async {
    final auth = FakeAuthRepository()
      ..registerError = const ApiException(
          'Voist es para personas de 13 años o más',
          status: 403,
          code: 'UNDERAGE');
    await pump(t, auth: auth);
    await t.tap(find.text('Crear cuenta'));
    await t.pumpAndSettle();
    await t.enterText(find.byKey(const Key('reg-email')), 'ana@test.com');
    await t.enterText(find.byKey(const Key('reg-username')), 'ana_01');
    await t.enterText(find.byKey(const Key('reg-password')), 'secreto123');
    await t.enterText(find.byKey(const Key('reg-birth')), '01/01/1990');
    await t.tap(find.byKey(const Key('reg-terms')));
    await t.tap(find.byKey(const Key('reg-submit')));
    await t.pumpAndSettle();
    expect(
        find.text('Voist es para personas de 13 años o más'), findsOneWidget);
  });

  testWidgets('registro: las normas se leen antes de crear la cuenta',
      (t) async {
    await pump(t);
    await t.tap(find.text('Crear cuenta'));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('reg-policies')));
    await t.pumpAndSettle();
    expect(find.text('Respeto'), findsOneWidget);
    expect(find.byKey(const Key('policies-minage')), findsOneWidget);
  });

  testWidgets('Google con cuenta nueva: la fecha inválida no cierra el diálogo',
      (t) async {
    final auth = FakeAuthRepository()..needsTerms = true;
    await pump(t, auth: auth, social: FakeSocial({SocialProvider.google}));
    await t.tap(find.byKey(const Key('social-google')));
    // El indicador de carga sigue girando mientras el diálogo está abierto: no se puede esperar a que «se asiente».
    await t.pump();
    await t.pump(const Duration(milliseconds: 400));
    await t.tap(find.byKey(const Key('social-terms-accept')));
    await t.pump();
    expect(find.text('Escribe tu fecha como DD/MM/AAAA'), findsOneWidget);
    expect(auth.lastAcceptTerms, isFalse);
    await t.enterText(find.byKey(const Key('social-birth')), '10/10/2020');
    await t.tap(find.byKey(const Key('social-terms-accept')));
    await t.pump();
    expect(find.textContaining('al menos 13 años'), findsOneWidget);
    expect(auth.lastAcceptTerms, isFalse);
  });

  group('cuenta suspendida', () {
    testWidgets(
        'temporal: dice hasta cuándo y deja apelar con las credenciales',
        (t) async {
      final until = DateTime.now().add(const Duration(days: 3));
      final auth = FakeAuthRepository()
        ..loginError = ApiException('suspendida',
            status: 403,
            code: 'ACCOUNT_SUSPENDED',
            data: {'banned': false, 'until': until.toUtc().toIso8601String()});
      final s = FakeSanctions()
        ..items = [
          sanctionJson('s1',
              type: 'SUSPENSION',
              active: true,
              expiresAt: until.toUtc().toIso8601String())
        ];
      await pump(t, auth: auth, sanctions: s);
      await login(t);
      final d = until.toLocal();
      expect(
          find.textContaining(
              'suspendida hasta el ${d.day.toString().padLeft(2, '0')}/${d.month.toString().padLeft(2, '0')}/${d.year}'),
          findsOneWidget);
      await t.tap(find.byKey(const Key('login-appeal')));
      await t.pumpAndSettle();
      expect(s.usedCredentials, (identifier: 'troll', password: 'secreto123'));
      expect(find.text('Suspensión · ${_today()}'), findsOneWidget);
      expect(find.textContaining('Vigente hasta'), findsOneWidget);

      await t.tap(find.byKey(const Key('appeal-s1')));
      await t.pumpAndSettle();
      await t.enterText(find.byKey(const Key('appeal-text')), 'corto');
      await t.tap(find.byKey(const Key('appeal-send')));
      await t.pumpAndSettle();
      expect(find.textContaining('mínimo 10'), findsOneWidget);
      expect(s.appeals, isEmpty);
      await t.enterText(find.byKey(const Key('appeal-text')),
          'Fue una broma entre amigos, no acoso');
      await t.tap(find.byKey(const Key('appeal-send')));
      await t.pumpAndSettle();
      expect(s.appeals, ['s1|Fue una broma entre amigos, no acoso']);
      expect(find.byKey(const Key('sanc-notice')), findsOneWidget);
      expect(find.text('Apelación en revisión'), findsOneWidget);
      expect(find.byKey(const Key('appeal-s1')), findsNothing); // una sola vez
    });

    testWidgets('baja permanente: lo dice sin fecha', (t) async {
      final auth = FakeAuthRepository()
        ..loginError = const ApiException('baja',
            status: 403,
            code: 'ACCOUNT_SUSPENDED',
            data: {'banned': true, 'until': null});
      await pump(t, auth: auth);
      await login(t);
      expect(find.textContaining('dada de baja'), findsOneWidget);
      expect(find.byKey(const Key('login-appeal')), findsOneWidget);
    });

    testWidgets('otro error de inicio de sesión no ofrece apelar', (t) async {
      final auth = FakeAuthRepository()
        ..loginError =
            const ApiException('Credenciales inválidas', status: 401);
      await pump(t, auth: auth);
      await login(t);
      expect(find.byKey(const Key('login-appeal')), findsNothing);
    });

    testWidgets('/appeal sin credenciales vuelve al inicio de sesión',
        (t) async {
      final c = await pump(t);
      c.read(routerProvider).go('/appeal');
      await t.pumpAndSettle();
      expect(find.byKey(const Key('login-submit')), findsOneWidget);
    });
  });

  group('historial dentro de la app', () {
    testWidgets('lista estados y apelaciones; sin sanciones lo dice',
        (t) async {
      final s = FakeSanctions()
        ..items = [
          sanctionJson('a',
              type: 'REMOVAL',
              appeal: 'OVERTURNED',
              revoked: true,
              appealable: false),
          sanctionJson('b', appeal: 'UPHELD', appealable: false),
          sanctionJson('c', type: 'BAN', active: true),
        ];
      final c =
          await pump(t, auth: FakeAuthRepository(restored: ana), sanctions: s);
      c.read(routerProvider).go('/sanctions');
      await t.pumpAndSettle();
      expect(find.text('Revocada'), findsOneWidget);
      expect(find.text('Apelación aceptada: sanción revocada'), findsOneWidget);
      expect(find.text('Apelación rechazada: se mantiene la decisión'),
          findsOneWidget);
      expect(find.text('Vigente'), findsOneWidget);
      expect(find.byKey(const Key('appeal-c')), findsOneWidget);
      expect(find.byKey(const Key('appeal-a')), findsNothing);

      s.items = [];
      c.read(routerProvider).go('/home');
      await t.pumpAndSettle();
      c.read(routerProvider).go('/sanctions');
      await t.pumpAndSettle();
      expect(find.byKey(const Key('sanc-empty')), findsOneWidget);
    });

    testWidgets('un error al apelar se muestra y no rompe la pantalla',
        (t) async {
      final s = FakeSanctions()
        ..items = [sanctionJson('c')]
        ..appealError =
            const ApiException('Ya apelaste esta sanción', status: 409);
      final c =
          await pump(t, auth: FakeAuthRepository(restored: ana), sanctions: s);
      c.read(routerProvider).go('/sanctions');
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('appeal-c')));
      await t.pumpAndSettle();
      await t.enterText(
          find.byKey(const Key('appeal-text')), 'Creo que fue un error mío');
      await t.tap(find.byKey(const Key('appeal-send')));
      await t.pumpAndSettle();
      expect(find.text('Ya apelaste esta sanción'), findsOneWidget);
    });

    testWidgets('el aviso de moderación lleva al historial', (t) async {
      final n = FakeNotifications()
        ..items = [
          {
            'id': '9',
            'type': 'SECURITY',
            'code': 'SANCTION_WARNING',
            'actor': null,
            'createdAt': DateTime.now().toUtc().toIso8601String(),
            'read': false,
            'link': '/sanctions',
          },
        ];
      final s = FakeSanctions()..items = [sanctionJson('w')];
      await pump(t,
          auth: FakeAuthRepository(restored: ana),
          sanctions: s,
          notifications: n);
      await t.tap(find.byKey(const Key('open-notifications')));
      await t.pumpAndSettle();
      expect(find.textContaining('advertencia'), findsOneWidget);
      await t.tap(find.byKey(const Key('notif-9')));
      await t.pumpAndSettle();
      expect(find.text('Advertencia · ${_today()}'), findsOneWidget);
    });
  });

  test('texto de los avisos de moderación', () {
    String text(String code) => AppNotification.fromJson({
          'id': '1',
          'type': 'SECURITY',
          'code': code,
          'actor': null,
          'createdAt': DateTime.now().toUtc().toIso8601String(),
          'read': false,
        }).text;
    expect(text('CONTENT_REMOVED'), contains('Retiramos'));
    expect(text('APPEAL_OVERTURNED'), contains('revocamos'));
    expect(text('APPEAL_UPHELD'), contains('mantenemos'));
    expect(text('CONTENT_HIDDEN'), contains('Ocultamos'));
    expect(text('CONTENT_RESTORED'), contains('volvió a estar visible'));
  });
}

String _today() {
  final d = DateTime.now();
  return '${d.day.toString().padLeft(2, '0')}/${d.month.toString().padLeft(2, '0')}/${d.year}';
}

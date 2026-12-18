import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:voist/core/network/api_client.dart';
import 'package:voist/features/auth/data/auth_repository_impl.dart';
import 'package:voist/features/posts/data/posts_repository_impl.dart';
import 'package:voist/features/posts/domain/post.dart';
import 'package:voist/features/profile/data/profile_repository_impl.dart';
import 'package:voist/features/profile/domain/profile.dart';
import 'package:voist/features/profile/presentation/profile_screen.dart';
import 'package:voist/shared/waveform_view.dart';

import 'support/fakes.dart';

Future<void> pumpProfile(
  WidgetTester tester, {
  required FakeProfileRepository profiles,
  required FakePostsRepository posts,
  String? username,
}) async {
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        authRepositoryProvider
            .overrideWithValue(FakeAuthRepository(restored: ana)),
        profileRepositoryProvider.overrideWithValue(profiles),
        postsRepositoryProvider.overrideWithValue(posts),
      ],
      child: MaterialApp(home: ProfileScreen(username: username)),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  group('modelos', () {
    test('Profile.fromJson: nombre, relación y valores por defecto', () {
      final p = Profile.fromJson(
          profileJson(relationship: 'PENDING', displayName: null));
      expect(p.name, 'bob'); // sin displayName usa el usuario
      expect(p.requested, isTrue);
      expect(p.following, isFalse);
      expect(Profile.fromJson({'id': 'x', 'username': 'y'}).followersCount, 0);
    });

    test('Post.fromJson y formatDuration', () {
      final p = Post.fromJson(postJson());
      expect(p.oneListen, isTrue);
      expect(p.waveform, [10, 50, 100, 40]);
      expect(p.plays, 2);
      expect(formatDuration(p.duration), '1:23');
      expect(formatDuration(const Duration(seconds: 5)), '0:05');
    });
  });

  testWidgets('perfil ajeno: muestra datos, contadores y publicaciones',
      (tester) async {
    await pumpProfile(
      tester,
      username: 'bob',
      profiles: FakeProfileRepository(profileJson()),
      posts: FakePostsRepository(pages: [
        {
          'items': [postJson(title: 'Mi historia', pinned: true)],
          'nextCursor': null,
        },
      ]),
    );
    expect(find.text('Bob Rivera'), findsOneWidget);
    expect(find.text('3 seguidores'), findsOneWidget);
    expect(find.text('7 seguidos'), findsOneWidget);
    expect(find.text('Mi historia'), findsOneWidget);
    expect(find.text('1:23'), findsOneWidget);
    expect(find.textContaining('OneListen'), findsOneWidget);
    expect(find.byKey(const Key('edit-profile')), findsNothing);
    expect(find.byKey(const Key('follow')), findsOneWidget);
  });

  testWidgets('seguir y dejar de seguir actualiza el botón y el contador',
      (tester) async {
    final repo = FakeProfileRepository(profileJson());
    await pumpProfile(tester,
        username: 'bob', profiles: repo, posts: FakePostsRepository());
    expect(find.text('Seguir'), findsOneWidget);

    await tester.tap(find.byKey(const Key('follow')));
    await tester.pumpAndSettle();
    expect(repo.calls, ['follow']);
    expect(find.text('Siguiendo'), findsOneWidget);
    expect(find.text('4 seguidores'), findsOneWidget);

    await tester.tap(find.byKey(const Key('follow')));
    await tester.pumpAndSettle();
    expect(repo.calls, ['follow', 'unfollow']);
    expect(find.text('Seguir'), findsOneWidget);
    expect(find.text('3 seguidores'), findsOneWidget);
  });

  testWidgets('solicitud pendiente se muestra como "Solicitado"',
      (tester) async {
    await pumpProfile(
      tester,
      username: 'bob',
      profiles: FakeProfileRepository(profileJson(relationship: 'PENDING')),
      posts: FakePostsRepository(),
    );
    expect(find.text('Solicitado'), findsOneWidget);
  });

  testWidgets('sin publicaciones muestra un estado vacío', (tester) async {
    await pumpProfile(tester,
        username: 'bob',
        profiles: FakeProfileRepository(profileJson()),
        posts: FakePostsRepository());
    expect(find.byKey(const Key('no-posts')), findsOneWidget);
  });

  testWidgets('"Cargar más" pide la siguiente página con el cursor y la añade',
      (tester) async {
    final posts = FakePostsRepository(pages: [
      {
        'items': [postJson(id: 'p1', title: 'Primera')],
        'nextCursor': '1',
      },
      {
        'items': [postJson(id: 'p2', title: 'Segunda')],
        'nextCursor': null,
      },
    ]);
    await pumpProfile(tester,
        username: 'bob',
        profiles: FakeProfileRepository(profileJson()),
        posts: posts);
    expect(find.text('Primera'), findsOneWidget);
    await tester.ensureVisible(find.byKey(const Key('load-more')));
    await tester.tap(find.byKey(const Key('load-more')));
    await tester.pumpAndSettle();
    expect(posts.cursors, [null, '1']);
    expect(find.text('Primera'), findsOneWidget);
    expect(find.text('Segunda'), findsOneWidget);
    expect(find.byKey(const Key('load-more')), findsNothing);
  });

  testWidgets('usuario inexistente muestra un mensaje claro', (tester) async {
    final repo = FakeProfileRepository(profileJson())
      ..getError = const ApiException('Usuario no encontrado', status: 404);
    await pumpProfile(tester,
        username: 'nadie', profiles: repo, posts: FakePostsRepository());
    expect(find.text('Usuario no encontrado'), findsOneWidget);
    expect(find.text('Reintentar'), findsOneWidget);
  });

  testWidgets(
      'perfil propio: botón de editar (no seguir) y guardado de cambios',
      (tester) async {
    final repo = FakeProfileRepository(profileJson(
        username: 'ana', isSelf: true, displayName: 'Ana', bio: 'vieja'));
    await pumpProfile(tester, profiles: repo, posts: FakePostsRepository());
    expect(find.byKey(const Key('follow')), findsNothing);

    await tester.tap(find.byKey(const Key('edit-profile')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('edit-name')), 'Ana María');
    await tester.enterText(find.byKey(const Key('edit-bio')), 'nueva bio');
    await tester.tap(find.byKey(const Key('edit-save')));
    await tester.pumpAndSettle();

    expect(repo.lastUpdate,
        {'displayName': 'Ana María', 'bio': 'nueva bio', 'isPrivate': false});
    expect(find.text('Ana María'), findsOneWidget);
    expect(find.text('nueva bio'), findsOneWidget);
  });

  testWidgets('WaveformView dibuja con datos, vacío y con progreso sin errores',
      (tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Column(
          children: [
            WaveformView(values: [10, 80, 40, 100], progress: 0.5),
            WaveformView(values: []),
            WaveformView(values: [0.1, 0.9], maxValue: 1),
          ],
        ),
      ),
    );
    expect(tester.takeException(), isNull);
    expect(find.byType(WaveformView), findsNWidgets(3));
  });
}

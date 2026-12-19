import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:voist/core/network/api_client.dart';
import 'package:voist/features/auth/data/auth_repository_impl.dart';
import 'package:voist/features/playback/data/audio_engine.dart';
import 'package:voist/features/posts/data/posts_repository_impl.dart';
import 'package:voist/features/posts/data/upload_service.dart';
import 'package:voist/features/profile/data/avatar_picker.dart';
import 'package:voist/features/profile/data/profile_repository_impl.dart';
import 'package:voist/features/profile/domain/profile.dart';
import 'package:voist/features/profile/presentation/profile_screen.dart';
import 'package:voist/features/profile/presentation/voice_bio_screen.dart';
import 'package:voist/features/recorder/data/recorder_service.dart';

import 'drafts_trim_test.dart' show FakePreview;
import 'player_test.dart' show FakeEngine;
import 'support/fakes.dart';

class FakePicker implements AvatarPicker {
  PickedAvatar? next = PickedAvatar(File('/tmp/foto.png'), 'image/png', 40000);
  int picks = 0;

  @override
  Future<PickedAvatar?> pick() async {
    picks++;
    return next;
  }
}

class BioUpload extends UploadService {
  BioUpload() : super(Dio(), Dio());
  final purposes = <String>[];
  Object? error;

  @override
  Future<UploadResult> upload(
    File file, {
    String purpose = 'POST',
    String contentType = 'audio/mp4',
    Duration? trimStart,
    Duration? trimEnd,
    void Function(double progress)? onProgress,
    void Function()? onProcessing,
  }) async {
    purposes.add(purpose);
    if (error != null) throw error!;
    return const UploadResult('asset-bio', 12000, [1, 2]);
  }
}

Map<String, dynamic> self({bool avatar = false, bool bio = false}) => {
      ...profileJson(username: 'ana', isSelf: true),
      'hasAvatar': avatar,
      'avatarUrl': avatar ? 'https://s3.test/a.png?sig=1' : null,
      'hasVoiceBio': bio,
      'voiceBio': bio
          ? {'url': 'https://s3.test/bio.m4a?sig=1', 'durationMs': 12000}
          : null,
    };

void main() {
  group('modelos', () {
    test('Profile lee la URL de la foto y la bio de voz', () {
      final p = Profile.fromJson(self(avatar: true, bio: true));
      expect(p.avatarUrl, contains('sig='));
      expect(p.voiceBio!.duration, const Duration(seconds: 12));
      final none = Profile.fromJson(profileJson());
      expect(none.avatarUrl, isNull);
      expect(none.voiceBio, isNull);
    });

    test('tipo de imagen por extensión', () {
      expect(imageContentType('/x/a.PNG'), 'image/png');
      expect(imageContentType('/x/a.webp'), 'image/webp');
      expect(imageContentType('/x/a.jpg'), 'image/jpeg');
      expect(imageContentType('/x/a'), 'image/jpeg');
    });
  });

  group('perfil propio', () {
    late FakeProfileRepository repo;
    late FakePicker picker;
    late List<FakeEngine> engines;

    Future<void> pumpMe(WidgetTester t, Map<String, dynamic> json,
        {String? username}) async {
      repo = FakeProfileRepository(json);
      picker = FakePicker();
      engines = [];
      await t.pumpWidget(ProviderScope(
        overrides: [
          authRepositoryProvider
              .overrideWithValue(FakeAuthRepository(restored: ana)),
          profileRepositoryProvider.overrideWithValue(repo),
          postsRepositoryProvider.overrideWithValue(FakePostsRepository()),
          avatarPickerProvider.overrideWithValue(picker),
          audioEngineFactoryProvider.overrideWithValue(() {
            final e = FakeEngine();
            engines.add(e);
            return e;
          }),
        ],
        child: MaterialApp(home: ProfileScreen(username: username)),
      ));
      await t.pumpAndSettle();
    }

    testWidgets('elegir foto la sube y refresca el perfil', (t) async {
      await pumpMe(t, self());
      expect(find.byKey(const Key('avatar-image')), findsNothing);
      await t.tap(find.byKey(const Key('avatar-edit')));
      await t.pumpAndSettle();
      expect(
          find.byKey(const Key('avatar-remove')), findsNothing); // aún sin foto
      await t.tap(find.byKey(const Key('avatar-choose')));
      await t.pumpAndSettle();
      expect(repo.calls, contains('avatar'));
      expect(repo.lastAvatarType, 'image/png');
      expect(find.byKey(const Key('avatar-image')), findsOneWidget);
    });

    testWidgets('una foto de más de 2 MB no se sube', (t) async {
      await pumpMe(t, self());
      picker.next =
          PickedAvatar(File('/tmp/x.jpg'), 'image/jpeg', 3 * 1024 * 1024);
      await t.tap(find.byKey(const Key('avatar-edit')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('avatar-choose')));
      await t.pumpAndSettle();
      expect(repo.calls, isNot(contains('avatar')));
      expect(find.text('La foto no puede pasar de 2 MB'), findsOneWidget);
    });

    testWidgets('cancelar el selector no cambia nada y un error se muestra',
        (t) async {
      await pumpMe(t, self());
      picker.next = null;
      await t.tap(find.byKey(const Key('avatar-edit')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('avatar-choose')));
      await t.pumpAndSettle();
      expect(repo.calls, isEmpty);

      picker.next = PickedAvatar(File('/tmp/f.png'), 'image/png', 10);
      repo.avatarError =
          const ApiException('El archivo no es una imagen válida');
      await t.tap(find.byKey(const Key('avatar-edit')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('avatar-choose')));
      await t.pumpAndSettle();
      expect(find.text('El archivo no es una imagen válida'), findsOneWidget);
    });

    testWidgets('quitar la foto', (t) async {
      await pumpMe(t, self(avatar: true));
      expect(find.byKey(const Key('avatar-image')), findsOneWidget);
      await t.tap(find.byKey(const Key('avatar-edit')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('avatar-remove')));
      await t.pumpAndSettle();
      expect(repo.calls, contains('remove-avatar'));
      expect(find.byKey(const Key('avatar-image')), findsNothing);
    });

    testWidgets('sin bio ofrece añadirla; con bio permite regrabar y quitar',
        (t) async {
      await pumpMe(t, self());
      expect(find.text('Añadir bio de voz'), findsOneWidget);
      expect(find.byKey(const Key('voice-bio-remove')), findsNothing);
      expect(find.byKey(const Key('voice-bio-play')), findsNothing);
    });

    testWidgets('con bio: se escucha y se puede quitar', (t) async {
      await pumpMe(t, self(bio: true));
      expect(find.text('Regrabar bio de voz'), findsOneWidget);
      await t.tap(find.byKey(const Key('voice-bio-play')));
      await t.pump();
      await t.pump();
      expect(engines.single.loaded.single, contains('bio.m4a'));
      expect(engines.single.lastMeta!.title, 'Bio de voz de Bob Rivera');
      expect(engines.single.plays, 1);
      // Pausar.
      await t.tap(find.byKey(const Key('voice-bio-play')));
      await t.pump();
      expect(engines.single.pauses, 1);

      await t.tap(find.byKey(const Key('voice-bio-remove')));
      await t.pumpAndSettle();
      expect(repo.voiceBioArg, isNull);
      expect(find.byKey(const Key('voice-bio-play')), findsNothing);
    });

    testWidgets('perfil ajeno: se oye su bio pero no hay controles de edición',
        (t) async {
      await pumpMe(
          t,
          {
            ...profileJson(),
            'hasVoiceBio': true,
            'voiceBio': {
              'url': 'https://s3.test/b.m4a?sig=1',
              'durationMs': 5000
            },
          },
          username: 'bob');
      expect(find.byKey(const Key('voice-bio-play')), findsOneWidget);
      expect(find.byKey(const Key('voice-bio-record')), findsNothing);
      expect(find.byKey(const Key('avatar-edit')), findsNothing);
    });
  });

  group('pantalla de la bio de voz', () {
    late FakeRecorder rec;
    late FakeProfileRepository repo;
    late BioUpload upload;
    late GoRouter router;

    Future<void> pumpBio(WidgetTester t) async {
      rec = FakeRecorder();
      repo = FakeProfileRepository(self());
      upload = BioUpload();
      router = GoRouter(routes: [
        GoRoute(path: '/', builder: (_, __) => const Text('perfil')),
        GoRoute(
            path: '/voice-bio/:username',
            builder: (_, s) =>
                VoiceBioScreen(username: s.pathParameters['username']!)),
      ]);
      await t.pumpWidget(ProviderScope(
        overrides: [
          recorderServiceProvider.overrideWithValue(rec),
          recordingPathProvider.overrideWithValue(() async => '/tmp/bio.m4a'),
          previewPlayerFactoryProvider.overrideWithValue(FakePreview.new),
          uploadServiceProvider.overrideWithValue(upload),
          profileRepositoryProvider.overrideWithValue(repo),
        ],
        child: MaterialApp.router(routerConfig: router),
      ));
      router.push('/voice-bio/ana');
      await t.pumpAndSettle();
    }

    Future<void> recordFor(WidgetTester t, Duration d) async {
      await t.tap(find.byKey(const Key('bio-rec-main')));
      await t.pump();
      await t.pump(d);
      if (find.byKey(const Key('bio-save')).evaluate().isEmpty) {
        await t.tap(find.byKey(const Key('bio-rec-main')));
        await t.pumpAndSettle();
      }
    }

    testWidgets('grabar, guardar sube como VOICE_BIO, fija la bio y vuelve',
        (t) async {
      await pumpBio(t);
      await recordFor(t, const Duration(seconds: 3));
      expect(find.byKey(const Key('bio-save')), findsOneWidget);
      await t.tap(find.byKey(const Key('bio-save')));
      await t.pumpAndSettle();
      expect(upload.purposes, ['VOICE_BIO']);
      expect(repo.voiceBioArg, 'asset-bio');
      expect(find.text('perfil'), findsOneWidget); // volvió
    });

    testWidgets('se detiene sola a los 30 s', (t) async {
      await pumpBio(t);
      await t.tap(find.byKey(const Key('bio-rec-main')));
      await t.pump();
      await t.pump(const Duration(seconds: 31));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('bio-save')), findsOneWidget);
      expect(rec.calls, contains('stop'));
    });

    testWidgets('si la subida falla muestra el error y deja reintentar',
        (t) async {
      await pumpBio(t);
      await recordFor(t, const Duration(seconds: 2));
      upload.error = const ApiException('Audio demasiado largo');
      await t.tap(find.byKey(const Key('bio-save')));
      await t.pumpAndSettle();
      expect(find.text('Audio demasiado largo'), findsOneWidget);
      upload.error = null;
      await t.tap(find.byKey(const Key('bio-save')));
      await t.pumpAndSettle();
      expect(repo.voiceBioArg, 'asset-bio');
    });

    testWidgets('si fijar la bio falla, el reintento no vuelve a subir',
        (t) async {
      await pumpBio(t);
      await recordFor(t, const Duration(seconds: 2));
      repo.voiceBioError = const ApiException('Sin conexión');
      await t.tap(find.byKey(const Key('bio-save')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('bio-error')), findsOneWidget);
      repo.voiceBioError = null;
      await t.tap(find.byKey(const Key('bio-save')));
      await t.pumpAndSettle();
      expect(upload.purposes, ['VOICE_BIO']); // una sola subida
      expect(repo.voiceBioArg, 'asset-bio');
    });

    testWidgets('repetir vuelve a grabar y sin permiso muestra el aviso',
        (t) async {
      await pumpBio(t);
      await recordFor(t, const Duration(seconds: 2));
      await t.tap(find.byKey(const Key('bio-redo')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('bio-rec-main')), findsOneWidget);
      rec.permission = false;
      await t.tap(find.byKey(const Key('bio-rec-main')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('bio-error')), findsOneWidget);
    });
  });
}

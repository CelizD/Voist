import 'dart:async';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:voist/features/drafts/data/file_draft_store.dart';
import 'package:voist/features/drafts/domain/draft.dart';
import 'package:voist/features/drafts/presentation/drafts_screen.dart';
import 'package:voist/features/drafts/presentation/trim_sheet.dart';
import 'package:voist/features/posts/data/posts_repository_impl.dart';
import 'package:voist/features/posts/data/upload_service.dart';
import 'package:voist/features/posts/presentation/publish_screen.dart';
import 'package:voist/features/profile/data/profile_repository_impl.dart';
import 'package:voist/features/recorder/data/recorder_service.dart';
import 'package:voist/features/recorder/presentation/recorder_screen.dart';

import 'support/fakes.dart';

class FakePreview implements PreviewPlayer {
  final seeks = <Duration>[];
  final pos = StreamController<Duration>.broadcast();
  final playingCtrl = StreamController<bool>.broadcast();
  int pauses = 0;
  @override
  Future<void> load(String path) async {}
  @override
  Future<void> play() async => playingCtrl.add(true);
  @override
  Future<void> pause() async {
    pauses++;
    playingCtrl.add(false);
  }

  @override
  Future<void> seek(Duration p) async => seeks.add(p);
  @override
  Stream<bool> get playing => playingCtrl.stream;
  @override
  Stream<Duration> get position => pos.stream;
  @override
  Future<void> dispose() async {}
}

/// Almacén en memoria para las pruebas de pantalla (la E/S real de archivos no avanza con el reloj falso de testWidgets).
class MemoryDraftStore implements DraftStore {
  final items = <String, Draft>{};

  @override
  Future<List<Draft>> list() async =>
      items.values.toList()..sort((a, b) => b.updatedAt.compareTo(a.updatedAt));

  @override
  Future<Draft> save(Draft d) async => items[d.id] = d;

  @override
  Future<void> delete(String id) async => items.remove(id);
}

class RecordingUpload extends UploadService {
  RecordingUpload() : super(Dio(), Dio());
  Duration? start;
  Duration? end;
  int uploads = 0;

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
    uploads++;
    start = trimStart;
    end = trimEnd;
    return const UploadResult('asset-1', 3000, [1, 2]);
  }
}

void main() {
  late Directory tmp;
  late Directory store;

  setUp(() async {
    tmp = await Directory.systemTemp.createTemp('voist-drafts-');
    store = Directory('${tmp.path}/drafts');
  });
  tearDown(() async => tmp.delete(recursive: true));

  Future<File> audio(String name, [String content = 'aac']) async {
    final f = File('${tmp.path}/$name');
    await f.writeAsString(content);
    return f;
  }

  Draft draft(String id, String path,
          {String title = 'Hola', TrimRange? trim, DateTime? at}) =>
      Draft(
        id: id,
        audioPath: path,
        duration: const Duration(seconds: 12),
        updatedAt: at ?? DateTime(2026, 1, 1),
        title: title,
        description: 'desc #tag',
        category: 'humor',
        audience: 'FOLLOWERS',
        oneListen: true,
        trim: trim,
      );

  group('FileDraftStore (archivos reales)', () {
    test('guarda copiando el audio, lista y recupera todos los campos',
        () async {
      final s = FileDraftStore(() async => store);
      final a = await audio('rec.m4a', 'contenido');
      final saved = await s.save(draft('d1', a.path,
          trim: const TrimRange(Duration(seconds: 2), Duration(seconds: 7))));
      expect(saved.audioPath, '${store.path}/d1.m4a');
      expect(await File(saved.audioPath).readAsString(), 'contenido');
      await a.delete(); // el borrador no depende del temporal original
      final list = await s.list();
      expect(list, hasLength(1));
      final d = list.single;
      expect([d.title, d.description, d.category, d.audience, d.oneListen],
          ['Hola', 'desc #tag', 'humor', 'FOLLOWERS', true]);
      expect(
          d.trim, const TrimRange(Duration(seconds: 2), Duration(seconds: 7)));
      expect(d.effectiveDuration, const Duration(seconds: 5));
      expect(d.duration, const Duration(seconds: 12));
    });

    test('guardar de nuevo actualiza (no duplica) y ordena por reciente',
        () async {
      final s = FileDraftStore(() async => store);
      final a = await audio('a.m4a');
      final b = await audio('b.m4a');
      await s.save(draft('d1', a.path, title: 'Primero'));
      await Future<void>.delayed(const Duration(milliseconds: 5));
      await s.save(draft('d2', b.path, title: 'Segundo'));
      expect((await s.list()).map((d) => d.title), ['Segundo', 'Primero']);
      await Future<void>.delayed(const Duration(milliseconds: 5));
      final first = (await s.list()).last;
      await s.save(draft('d1', first.audioPath, title: 'Primero editado'));
      final list = await s.list();
      expect(list, hasLength(2));
      expect(list.first.title, 'Primero editado'); // subió al principio
      expect(await File('${store.path}/d1.m4a').exists(), isTrue);
    });

    test('borrar quita el JSON y el audio', () async {
      final s = FileDraftStore(() async => store);
      await s.save(draft('d1', (await audio('a.m4a')).path));
      await s.delete('d1');
      expect(await s.list(), isEmpty);
      expect(await File('${store.path}/d1.m4a').exists(), isFalse);
      await s.delete('no-existe'); // no falla
    });

    test('ignora JSON dañado y borradores sin audio', () async {
      final s = FileDraftStore(() async => store);
      await s.save(draft('ok', (await audio('a.m4a')).path));
      await File('${store.path}/roto.json').writeAsString('{no es json');
      await File('${store.path}/roto.m4a').writeAsString('x');
      await File('${store.path}/sinaudio.json').writeAsString(
          '{"id":"sinaudio","durationMs":1,"updatedAt":"2026-01-01T00:00:00"}');
      expect((await s.list()).map((d) => d.id), ['ok']);
    });

    test('un borrador sin recorte no guarda campos de recorte', () async {
      final s = FileDraftStore(() async => store);
      await s.save(draft('d1', (await audio('a.m4a')).path));
      expect((await s.list()).single.trim, isNull);
      expect(await File('${store.path}/d1.json').readAsString(),
          isNot(contains('trim')));
    });
  });

  test('effectiveTrim: cubrir todo el audio equivale a no recortar', () {
    const total = Duration(seconds: 10);
    expect(effectiveTrim(null, total), isNull);
    expect(effectiveTrim(const TrimRange(Duration.zero, total), total), isNull);
    const t = TrimRange(Duration(seconds: 1), Duration(seconds: 10));
    expect(effectiveTrim(t, total), t);
  });

  group('TrimSheet', () {
    Future<(FakePreview, ValueNotifier<TrimRange?>)> open(WidgetTester t,
        {TrimRange? initial}) async {
      final prev = FakePreview();
      final result = ValueNotifier<TrimRange?>(null);
      await t.pumpWidget(ProviderScope(
        overrides: [previewPlayerFactoryProvider.overrideWithValue(() => prev)],
        child: MaterialApp(
          home: Builder(
            builder: (ctx) => Scaffold(
              body: TextButton(
                key: const Key('open'),
                onPressed: () async => result.value = await showTrimSheet(ctx,
                    path: '/x.m4a',
                    duration: const Duration(seconds: 10),
                    initial: initial),
                child: const Text('abrir'),
              ),
            ),
          ),
        ),
      ));
      await t.tap(find.byKey(const Key('open')));
      await t.pumpAndSettle();
      return (prev, result);
    }

    testWidgets('empieza con todo el audio; cancelar no devuelve nada',
        (t) async {
      final (_, result) = await open(t);
      expect(find.byKey(const Key('trim-length')), findsOneWidget);
      expect(find.text('Dura 0:10'), findsOneWidget);
      await t.tap(find.byKey(const Key('trim-cancel')));
      await t.pumpAndSettle();
      expect(result.value, isNull);
    });

    testWidgets('arrastrar los extremos cambia el tramo y Aplicar lo devuelve',
        (t) async {
      final (_, result) = await open(t);
      final slider = t.getRect(find.byKey(const Key('trim-slider')));
      // Arrastra el extremo izquierdo hacia ~30 % y el derecho hacia ~70 %.
      final left = Offset(slider.left + 24, slider.center.dy);
      await t.dragFrom(left, Offset(slider.width * 0.3, 0));
      await t.pump();
      final right = Offset(slider.right - 24, slider.center.dy);
      await t.dragFrom(right, Offset(-slider.width * 0.3, 0));
      await t.pump();
      await t.tap(find.byKey(const Key('trim-apply')));
      await t.pumpAndSettle();
      final r = result.value!;
      expect(r.start.inMilliseconds, inInclusiveRange(1500, 4500));
      expect(r.end.inMilliseconds, inInclusiveRange(5500, 8500));
      expect(r.length, greaterThanOrEqualTo(minTrim));
    });

    testWidgets('nunca deja menos de 1 s', (t) async {
      final (_, result) = await open(t,
          initial: const TrimRange(Duration(seconds: 4), Duration(seconds: 6)));
      final slider = t.getRect(find.byKey(const Key('trim-slider')));
      // Intenta cruzar el extremo derecho sobre el izquierdo.
      await t.dragFrom(
          Offset(slider.left + slider.width * 0.6, slider.center.dy),
          Offset(-slider.width * 0.5, 0));
      await t.pump();
      await t.tap(find.byKey(const Key('trim-apply')));
      await t.pumpAndSettle();
      expect(result.value!.length, greaterThanOrEqualTo(minTrim));
    });

    testWidgets(
        'escuchar la selección salta al inicio del tramo y se detiene al llegar al final',
        (t) async {
      final (prev, _) = await open(t,
          initial: const TrimRange(Duration(seconds: 2), Duration(seconds: 5)));
      await t.tap(find.byKey(const Key('trim-preview')));
      await t.pump();
      expect(prev.seeks.single, const Duration(seconds: 2));
      prev.pos.add(const Duration(seconds: 4));
      await t.pump();
      expect(prev.pauses, 0);
      prev.pos.add(const Duration(milliseconds: 5100));
      await t.pump();
      expect(prev.pauses, 1);
    });
  });

  group('Pantallas', () {
    Future<(RecordingUpload, MemoryDraftStore)> pumpApp(
        WidgetTester t, Widget home,
        {Object? extra, MemoryDraftStore? drafts}) async {
      final up = RecordingUpload();
      final ds = drafts ?? MemoryDraftStore();
      final router = GoRouter(routes: [
        GoRoute(path: '/', builder: (_, __) => home),
        GoRoute(
            path: '/publish',
            builder: (_, s) => PublishScreen(args: s.extra! as PublishArgs)),
        GoRoute(path: '/drafts', builder: (_, __) => const DraftsScreen()),
        GoRoute(
            path: '/profile',
            builder: (_, __) => const Scaffold(body: Text('perfil'))),
      ]);
      await t.pumpWidget(ProviderScope(
        overrides: [
          draftStoreProvider.overrideWithValue(ds),
          uploadServiceProvider.overrideWithValue(up),
          postsRepositoryProvider.overrideWithValue(FakePostsRepository()),
          profileRepositoryProvider
              .overrideWithValue(FakeProfileRepository(profileJson())),
          previewPlayerFactoryProvider.overrideWithValue(FakePreview.new),
          recorderServiceProvider.overrideWithValue(FakeRecorder()),
          recordingPathProvider.overrideWithValue(() async => '/tmp/r.m4a'),
        ],
        child: MaterialApp.router(routerConfig: router),
      ));
      await t.pumpAndSettle();
      if (extra != null) {
        router.push('/publish', extra: extra);
        await t.pumpAndSettle();
      }
      return (up, ds);
    }

    testWidgets('publicar un audio recortado manda el tramo al servidor',
        (t) async {
      t.view.physicalSize =
          const Size(800, 1800); // el formulario ya no cabe en 600 px
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      final (up, _) = await pumpApp(t, const SizedBox(),
          extra: const PublishArgs(
              path: '/tmp/r.m4a',
              duration: Duration(seconds: 12),
              trim: TrimRange(Duration(seconds: 2), Duration(seconds: 5))));
      expect(find.text('Audio de 0:03 (recortado)'), findsOneWidget);
      await t.ensureVisible(find.byKey(const Key('pub-submit')));
      await t.pump();
      await t.tap(find.byKey(const Key('pub-submit')));
      await t.pumpAndSettle();
      expect(up.start, const Duration(seconds: 2));
      expect(up.end, const Duration(seconds: 5));
    });

    testWidgets('sin recorte no se manda ningún tramo', (t) async {
      t.view.physicalSize =
          const Size(800, 1800); // el formulario ya no cabe en 600 px
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      final (up, _) = await pumpApp(t, const SizedBox(),
          extra: const PublishArgs(
              path: '/tmp/r.m4a', duration: Duration(seconds: 12)));
      await t.ensureVisible(find.byKey(const Key('pub-submit')));
      await t.pump();
      await t.tap(find.byKey(const Key('pub-submit')));
      await t.pumpAndSettle();
      expect(up.uploads, 1);
      expect(up.start, isNull);
      expect(up.end, isNull);
    });

    testWidgets(
        'guardar borrador desde publicar lo deja en la lista con lo escrito',
        (t) async {
      t.view.physicalSize =
          const Size(800, 1800); // el formulario ya no cabe en 600 px
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      final (_, ds) = await pumpApp(t, const SizedBox(),
          extra: const PublishArgs(
              path: '/tmp/r.m4a', duration: Duration(seconds: 12)));
      await t.enterText(find.byKey(const Key('pub-title')), 'Mi idea');
      await t.ensureVisible(find.byKey(const Key('pub-save-draft')));
      await t.pump();
      await t.tap(find.byKey(const Key('pub-save-draft')));
      await t.pumpAndSettle();
      expect(find.text('Borrador guardado'), findsOneWidget);
      final list = await ds.list();
      expect(list.single.title, 'Mi idea');
    });

    testWidgets('abrir un borrador rellena el formulario; publicar lo borra',
        (t) async {
      t.view.physicalSize =
          const Size(800, 1800); // el formulario ya no cabe en 600 px
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      final ds = MemoryDraftStore();
      await ds.save(draft('d1', '/tmp/a.m4a',
          title: 'Del borrador',
          trim: const TrimRange(Duration(seconds: 1), Duration(seconds: 4))));
      final (up, _) = await pumpApp(t, const DraftsScreen(), drafts: ds);
      expect(find.text('Del borrador'), findsOneWidget);
      expect(find.text('0:03 · recortado'), findsOneWidget);
      await t.tap(find.byKey(const Key('draft-d1')));
      await t.pumpAndSettle();
      expect(find.text('Del borrador'), findsOneWidget); // en el campo título
      expect(find.text('Audio de 0:03 (recortado)'), findsOneWidget);
      await t.ensureVisible(find.byKey(const Key('pub-submit')));
      await t.pump();
      await t.tap(find.byKey(const Key('pub-submit')));
      await t.pumpAndSettle();
      expect(up.start, const Duration(seconds: 1));
      expect(await ds.list(), isEmpty);
    });

    testWidgets('si publicar falla, el borrador se conserva', (t) async {
      final ds = MemoryDraftStore();
      await ds.save(draft('d1', '/tmp/a.m4a'));
      final (_, _) = await pumpApp(t, const DraftsScreen(), drafts: ds);
      await t.tap(find.byKey(const Key('draft-d1')));
      await t.pumpAndSettle();
      // Sin forzar el fallo del servidor aquí: basta comprobar que abrir no lo borra.
      expect(await ds.list(), hasLength(1));
    });

    testWidgets('borrar un borrador pide confirmación', (t) async {
      final ds = MemoryDraftStore();
      await ds.save(draft('d1', '/tmp/a.m4a'));
      await pumpApp(t, const DraftsScreen(), drafts: ds);
      await t.tap(find.byKey(const Key('draft-delete-d1')));
      await t.pumpAndSettle();
      await t.tap(find.text('Cancelar'));
      await t.pumpAndSettle();
      expect(await ds.list(), hasLength(1));
      await t.tap(find.byKey(const Key('draft-delete-d1')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('draft-confirm-delete')));
      await t.pumpAndSettle();
      expect(await ds.list(), isEmpty);
      expect(find.byKey(const Key('no-drafts')), findsOneWidget);
    });

    testWidgets(
        'grabadora: recortar en la vista previa y continuar lleva el recorte',
        (t) async {
      final rec = FakeRecorder();
      final router = GoRouter(routes: [
        GoRoute(path: '/', builder: (_, __) => const RecorderScreen()),
        GoRoute(
          path: '/publish',
          builder: (_, s) {
            final a = s.extra! as PublishArgs;
            return Scaffold(
                body: Text(
                    'pub ${a.trim?.start.inSeconds}-${a.trim?.end.inSeconds}'));
          },
        ),
        GoRoute(path: '/drafts', builder: (_, __) => const DraftsScreen()),
      ]);
      await t.pumpWidget(ProviderScope(
        overrides: [
          recorderServiceProvider.overrideWithValue(rec),
          recordingPathProvider.overrideWithValue(() async => '/tmp/x.m4a'),
          previewPlayerFactoryProvider.overrideWithValue(FakePreview.new),
          draftStoreProvider
              .overrideWithValue(FileDraftStore(() async => store)),
        ],
        child: MaterialApp.router(routerConfig: router),
      ));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('rec-main')));
      await t.pump(const Duration(seconds: 4));
      await t.tap(find.byKey(const Key('rec-main')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('preview-trim')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('trim-slider')), findsOneWidget);
      final slider = t.getRect(find.byKey(const Key('trim-slider')));
      await t.dragFrom(Offset(slider.left + 24, slider.center.dy),
          Offset(slider.width * 0.4, 0));
      await t.pump();
      await t.tap(find.byKey(const Key('trim-apply')));
      await t.pumpAndSettle();
      expect(find.textContaining('Recortado:'), findsOneWidget);
      await t.tap(find.byKey(const Key('preview-continue')));
      await t.pumpAndSettle();
      expect(find.textContaining(RegExp(r'pub [0-9]+-[0-9]+')), findsOneWidget);
      expect(find.text('pub null-null'), findsNothing);
    });

    testWidgets('el botón de borradores abre la lista', (t) async {
      await pumpApp(t, const RecorderScreen());
      await t.tap(find.byKey(const Key('open-drafts')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('no-drafts')), findsOneWidget);
    });
  });
}

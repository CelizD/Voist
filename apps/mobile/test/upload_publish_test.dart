import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:voist/core/network/api_client.dart';
import 'package:voist/features/posts/data/posts_repository_impl.dart';
import 'package:voist/features/posts/data/upload_service.dart';
import 'package:voist/features/posts/presentation/publish_controller.dart';

import 'support/fakes.dart';
import 'support/fake_adapter.dart';

void main() {
  late File file;

  setUp(() async {
    final dir = await Directory.systemTemp.createTemp('voist_test');
    file = File('${dir.path}/a.m4a')
      ..writeAsBytesSync(List.generate(5000, (i) => i % 256));
    addTearDown(() => dir.delete(recursive: true));
  });

  group('UploadService', () {
    UploadService build(FakeAdapter api, FakeAdapter storage,
        {Duration? timeout}) {
      Dio dio(FakeAdapter a) => Dio(BaseOptions(baseUrl: 'http://api.test/v1'))
        ..httpClientAdapter = a;
      return UploadService(
        dio(api),
        dio(storage),
        pollInterval: const Duration(milliseconds: 5),
        processingTimeout: timeout ?? const Duration(seconds: 2),
      );
    }

    test('sube con la URL firmada, avisa y espera al worker', () async {
      var polls = 0;
      final api = FakeAdapter((o, b) {
        switch ('${o.method} ${o.path}') {
          case 'POST /audio/uploads':
            expect(bodyJson(b), {
              'purpose': 'POST',
              'contentType': 'audio/mp4',
              'sizeBytes': 5000
            });
            return jsonBody({
              'id': 'a1',
              'uploadUrl': 'http://s3.test/raw/u1/a1?sig=1',
              'headers': {'Content-Type': 'audio/mp4'},
              'maxSeconds': 300,
            }, 201);
          case 'POST /audio/uploads/a1/complete':
            return jsonBody({'id': 'a1', 'status': 'PROCESSING'});
          case 'GET /audio/a1':
            polls++;
            return polls < 3
                ? jsonBody({'id': 'a1', 'status': 'PROCESSING'})
                : jsonBody({
                    'id': 'a1',
                    'status': 'READY',
                    'durationMs': 4200,
                    'waveform': [1, 50, 100]
                  });
        }
        throw StateError('petición inesperada ${o.method} ${o.path}');
      });
      final storage = FakeAdapter((o, b) {
        expect(o.method, 'PUT');
        expect(o.headers['Content-Type'], 'audio/mp4');
        expect(
            o.headers['content-length'] ?? o.headers['Content-Length'], 5000);
        expect(b.length, 5000); // los bytes llegan completos
        expect(o.headers.containsKey('Authorization'),
            isFalse); // la URL firmada no lleva nuestro token
        return ResponseBody.fromString('', 200);
      });

      final progress = <double>[];
      var processing = false;
      final res = await build(api, storage).upload(
        file,
        onProgress: progress.add,
        onProcessing: () => processing = true,
      );

      expect(res.assetId, 'a1');
      expect(res.durationMs, 4200);
      expect(res.waveform, [1, 50, 100]);
      expect(processing, isTrue);
      expect(progress.last, 1);
      expect(polls, 3);
      // El orden importa: complete solo después de subir.
      expect(api.log.map((o) => '${o.method} ${o.path}').take(2),
          ['POST /audio/uploads', 'POST /audio/uploads/a1/complete']);
      expect(storage.log, hasLength(1));
    });

    test('si el worker rechaza el audio, lanza el motivo', () async {
      final api = FakeAdapter((o, b) {
        if (o.path == '/audio/uploads') {
          return jsonBody(
              {'id': 'a1', 'uploadUrl': 'http://s3.test/x', 'headers': {}},
              201);
        }
        if (o.path.endsWith('/complete')) {
          return jsonBody({'status': 'PROCESSING'});
        }
        return jsonBody({'status': 'FAILED', 'error': 'Duración máxima: 300s'});
      });
      final storage = FakeAdapter((o, b) => ResponseBody.fromString('', 200));
      await expectLater(
        build(api, storage).upload(file),
        throwsA(isA<ApiException>()
            .having((e) => e.message, 'message', 'Duración máxima: 300s')),
      );
    });

    test('si el procesamiento no termina a tiempo, falla con un mensaje claro',
        () async {
      final api = FakeAdapter((o, b) {
        if (o.path == '/audio/uploads') {
          return jsonBody(
              {'id': 'a1', 'uploadUrl': 'http://s3.test/x', 'headers': {}},
              201);
        }
        return jsonBody({'status': 'PROCESSING'});
      });
      final storage = FakeAdapter((o, b) => ResponseBody.fromString('', 200));
      await expectLater(
        build(api, storage, timeout: const Duration(milliseconds: 50))
            .upload(file),
        throwsA(isA<ApiException>()
            .having((e) => e.message, 'message', contains('tarda demasiado'))),
      );
    });

    test('si falla la subida al almacenamiento no avisa al servidor', () async {
      final api = FakeAdapter((o, b) => jsonBody(
          {'id': 'a1', 'uploadUrl': 'http://s3.test/x', 'headers': {}}, 201));
      final storage = FakeAdapter((o, b) =>
          ResponseBody.fromString('<Error>SignatureDoesNotMatch</Error>', 403));
      await expectLater(
          build(api, storage).upload(file), throwsA(isA<ApiException>()));
      expect(api.count('POST', '/audio/uploads/a1/complete'), 0);
    });
  });

  group('PublishController', () {
    late FakePostsRepository posts;
    late _FakeUpload upload;
    late ProviderContainer c;

    setUp(() {
      posts = FakePostsRepository();
      upload = _FakeUpload();
      c = ProviderContainer(overrides: [
        postsRepositoryProvider.overrideWithValue(posts),
        uploadServiceProvider.overrideWithValue(upload),
      ]);
      addTearDown(c.dispose);
      c.listen(publishControllerProvider,
          (_, __) {}); // mantiene vivo el provider autoDispose
    });

    PublishRequest req({bool oneListen = false}) => PublishRequest(
        path: file.path,
        title: ' Hola ',
        category: 'humor',
        audience: 'FOLLOWERS',
        oneListen: oneListen);

    test('sube, publica y termina; OneListen se traduce a ONE_LISTEN',
        () async {
      await c
          .read(publishControllerProvider.notifier)
          .publish(req(oneListen: true));
      expect(c.read(publishControllerProvider).stage, PublishStage.done);
      expect(upload.calls, 1);
      expect(posts.created.single, containsPair('listenMode', 'ONE_LISTEN'));
      expect(posts.created.single, containsPair('audience', 'FOLLOWERS'));
      expect(posts.created.single, containsPair('assetId', 'asset-1'));
    });

    test('por defecto el modo de escucha es ilimitado', () async {
      await c.read(publishControllerProvider.notifier).publish(req());
      expect(posts.created.single, containsPair('listenMode', 'UNLIMITED'));
    });

    test('si falla la subida, informa y no publica', () async {
      upload.error = const ApiException('Duración máxima: 300s');
      await c.read(publishControllerProvider.notifier).publish(req());
      final s = c.read(publishControllerProvider);
      expect(s.stage, PublishStage.error);
      expect(s.error, 'Duración máxima: 300s');
      expect(s.assetId, isNull);
      expect(posts.created, isEmpty);
    });

    test('si falla publicar, el reintento NO vuelve a subir el audio',
        () async {
      posts.createError =
          const ApiException('Límite de 20 publicaciones por día', status: 429);
      final ctl = c.read(publishControllerProvider.notifier);
      await ctl.publish(req());
      var s = c.read(publishControllerProvider);
      expect(s.stage, PublishStage.error);
      expect(s.assetId, 'asset-1');
      expect(upload.calls, 1);

      posts.createError = null;
      await ctl.publish(req());
      s = c.read(publishControllerProvider);
      expect(s.stage, PublishStage.done);
      expect(upload.calls, 1); // sigue siendo 1
      expect(posts.created, hasLength(1));
    });

    test('ignora una segunda pulsación mientras está ocupado', () async {
      final ctl = c.read(publishControllerProvider.notifier);
      final first = ctl.publish(req());
      final second = ctl.publish(req());
      await Future.wait([first, second]);
      expect(upload.calls, 1);
      expect(posts.created, hasLength(1));
    });
  });
}

class _FakeUpload extends UploadService {
  _FakeUpload() : super(Dio(), Dio());

  int calls = 0;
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
    calls++;
    await Future<void>.delayed(const Duration(milliseconds: 5));
    if (error != null) throw error!;
    onProgress?.call(1);
    onProcessing?.call();
    return const UploadResult('asset-1', 4000, [1, 2, 3]);
  }
}

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:voist/core/config/config.dart';
import 'package:voist/features/recorder/data/recorder_service.dart';
import 'package:voist/features/recorder/presentation/recorder_controller.dart';

import 'support/fakes.dart';

void main() {
  late FakeRecorder rec;
  late ProviderContainer c;

  setUp(() {
    rec = FakeRecorder();
    c = ProviderContainer(overrides: [
      recorderServiceProvider.overrideWithValue(rec),
      recordingPathProvider.overrideWithValue(() async => '/tmp/x.m4a'),
    ]);
    addTearDown(c.dispose);
  });

  RecorderController ctl() => c.read(recorderControllerProvider.notifier);
  RecorderState st() => c.read(recorderControllerProvider);

  testWidgets('sin permiso de micrófono no graba y explica por qué',
      (tester) async {
    rec.permission = false;
    await ctl().start();
    expect(st().status, RecorderStatus.error);
    expect(st().error, contains('permiso del micrófono'));
    expect(rec.calls, isEmpty);
  });

  testWidgets('graba, cuenta el tiempo y termina con la ruta del archivo',
      (tester) async {
    await ctl().start();
    expect(st().status, RecorderStatus.recording);
    expect(rec.calls, ['start:/tmp/x.m4a']);
    await tester.pump(const Duration(seconds: 2));
    expect(st().elapsed.inMilliseconds, inInclusiveRange(1900, 2100));
    await ctl().stop();
    expect(st().status, RecorderStatus.recorded);
    expect(st().path, '/tmp/rec.m4a');
    final frozen = st().elapsed;
    await tester.pump(const Duration(seconds: 3));
    expect(st().elapsed, frozen); // el reloj se detiene al terminar
  });

  testWidgets('pausar detiene el reloj y reanudar lo continúa', (tester) async {
    await ctl().start();
    await tester.pump(const Duration(seconds: 1));
    await ctl().pause();
    final atPause = st().elapsed;
    await tester.pump(const Duration(seconds: 5));
    expect(st().status, RecorderStatus.paused);
    expect(st().elapsed, atPause);
    await ctl().resume();
    await tester.pump(const Duration(seconds: 1));
    expect(st().elapsed, greaterThan(atPause));
    expect(rec.calls, containsAllInOrder(['pause', 'resume']));
    await ctl().stop();
  });

  testWidgets('la onda conserva solo los últimos niveles', (tester) async {
    await ctl().start();
    for (var i = 0; i < 100; i++) {
      rec.level.add(i / 100);
      await tester.pump(const Duration(milliseconds: 1));
    }
    expect(st().levels.length, 60);
    expect(st().levels.last, closeTo(0.99, 1e-9));
    await ctl().stop();
  });

  testWidgets('se detiene sola al llegar al límite de grabación',
      (tester) async {
    await ctl().start();
    await tester.pump(maxRecording + const Duration(seconds: 1));
    await tester.pump();
    expect(st().status, RecorderStatus.recorded);
    expect(st().elapsed, maxRecording);
    expect(rec.calls.where((e) => e == 'stop').length, 1);
  });

  testWidgets('descartar cancela la grabación y vuelve al inicio',
      (tester) async {
    await ctl().start();
    await tester.pump(const Duration(seconds: 1));
    await ctl().discard();
    expect(st().status, RecorderStatus.idle);
    expect(st().elapsed, Duration.zero);
    expect(rec.calls.last, 'cancel');
  });

  testWidgets('repetir tras grabar descarta sin cancelar el micrófono',
      (tester) async {
    await ctl().start();
    await ctl().stop();
    await ctl().discard();
    expect(st().status, RecorderStatus.idle);
    expect(rec.calls.where((e) => e == 'cancel'), isEmpty);
  });

  testWidgets('un fallo al iniciar deja un error y libera los temporizadores',
      (tester) async {
    rec.startError = Exception('micrófono ocupado');
    await ctl().start();
    expect(st().status, RecorderStatus.error);
    expect(st().error, contains('micrófono ocupado'));
    await tester
        .pump(const Duration(seconds: 1)); // no debe haber temporizadores vivos
  });

  testWidgets('si el servicio no devuelve archivo se informa del error',
      (tester) async {
    rec.stopResult = null;
    await ctl().start();
    await ctl().stop();
    expect(st().status, RecorderStatus.error);
  });

  testWidgets('iniciar dos veces no abre dos grabaciones', (tester) async {
    await ctl().start();
    await ctl().start();
    expect(rec.calls.where((e) => e.startsWith('start')).length, 1);
    await ctl().stop();
  });
}

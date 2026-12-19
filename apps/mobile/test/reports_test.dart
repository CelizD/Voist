import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:voist/core/network/api_client.dart';
import 'package:voist/features/reports/data/reports_repository_impl.dart';
import 'package:voist/features/reports/domain/reports.dart';
import 'package:voist/features/reports/presentation/report_sheet.dart';

import 'support/fake_adapter.dart';

class FakeReports implements ReportsRepository {
  final calls = <List<Object?>>[];
  Object? error;

  @override
  Future<void> report(ReportTarget type, String id, ReportReason reason,
      {String? details}) async {
    calls.add([type, id, reason, details]);
    if (error != null) throw error!;
  }
}

void main() {
  group('repositorio', () {
    Dio build(FakeAdapter a) =>
        Dio(BaseOptions(baseUrl: 'http://api.test/v1'))..httpClientAdapter = a;

    test('envía tipo, id, motivo y detalles recortados', () async {
      final a = FakeAdapter((o, b) => jsonBody({'id': 'r1'}));
      await ReportsRepositoryImpl(build(a)).report(
          ReportTarget.reply, 'x1', ReportReason.spam,
          details: '  mucha publicidad ');
      expect(a.count('POST', '/reports'), 1);
      expect(bodyJson(a.bodies.single), {
        'targetType': 'REPLY',
        'targetId': 'x1',
        'reason': 'SPAM',
        'details': 'mucha publicidad',
      });
    });

    test('sin detalles no manda el campo y los errores se traducen', () async {
      final a = FakeAdapter(
          (o, b) => jsonBody({'message': 'Demasiadas denuncias hoy'}, 429));
      await expectLater(
          ReportsRepositoryImpl(build(a))
              .report(ReportTarget.user, 'u', ReportReason.other, details: ' '),
          throwsA(isA<ApiException>()
              .having((e) => e.message, 'message', 'Demasiadas denuncias hoy')
              .having((e) => e.status, 'status', 429)));
      expect(bodyJson(a.bodies.single), isNot(contains('details')));
    });
  });

  group('hoja de denuncia', () {
    Future<FakeReports> pump(WidgetTester t, {Object? error}) async {
      final repo = FakeReports()..error = error;
      await t.pumpWidget(ProviderScope(
        overrides: [reportsRepositoryProvider.overrideWithValue(repo)],
        child: const MaterialApp(
          home: Scaffold(
              body: ReportButton(type: ReportTarget.post, targetId: 'p1')),
        ),
      ));
      await t.tap(find.byTooltip('Denunciar'));
      await t.pumpAndSettle();
      return repo;
    }

    testWidgets('no se puede enviar sin elegir motivo', (t) async {
      await pump(t);
      final send = t.widget<FilledButton>(find.byKey(const Key('report-send')));
      expect(send.onPressed, isNull);
    });

    testWidgets('envía, cierra y confirma', (t) async {
      final repo = await pump(t);
      await t.tap(find.byKey(const Key('report-reason-HARASSMENT')));
      await t.pump();
      await t.enterText(find.byKey(const Key('report-details')), 'me insulta');
      await t.tap(find.byKey(const Key('report-send')));
      await t.pumpAndSettle();
      expect(repo.calls.single,
          [ReportTarget.post, 'p1', ReportReason.harassment, 'me insulta']);
      expect(find.byKey(const Key('report-send')), findsNothing);
      expect(find.text('Gracias, revisaremos tu denuncia'), findsOneWidget);
    });

    testWidgets('si falla muestra el error y deja reintentar', (t) async {
      final repo = await pump(t, error: const ApiException('Sin conexión'));
      await t.tap(find.byKey(const Key('report-reason-SPAM')));
      await t.pump();
      await t.tap(find.byKey(const Key('report-send')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('report-error')), findsOneWidget);
      expect(find.text('Sin conexión'), findsOneWidget);
      repo.error = null;
      await t.ensureVisible(find.byKey(const Key('report-send')));
      await t.tap(find.byKey(const Key('report-send')));
      await t.pumpAndSettle();
      expect(repo.calls.length, 2);
      expect(find.byKey(const Key('report-send')), findsNothing);
    });
  });
}

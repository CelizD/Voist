import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../../core/providers/providers.dart';
import '../domain/reports.dart';

final reportsRepositoryProvider = Provider<ReportsRepository>(
  (ref) => ReportsRepositoryImpl(ref.watch(dioProvider)),
);

class ReportsRepositoryImpl implements ReportsRepository {
  ReportsRepositoryImpl(this._dio);

  final Dio _dio;

  @override
  Future<void> report(ReportTarget type, String id, ReportReason reason,
      {String? details}) async {
    try {
      final text = details?.trim();
      await _dio.post<Object>('/reports', data: {
        'targetType': type.api,
        'targetId': id,
        'reason': reason.api,
        if (text != null && text.isNotEmpty) 'details': text,
      });
    } catch (e) {
      throw toApiException(e);
    }
  }
}

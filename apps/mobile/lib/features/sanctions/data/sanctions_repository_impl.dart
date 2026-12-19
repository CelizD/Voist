import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../../core/providers/providers.dart';
import '../domain/sanctions.dart';

final sanctionsRepositoryProvider = Provider<SanctionsRepository>(
  (ref) => SanctionsRepositoryImpl(ref.watch(dioProvider)),
);

class SanctionsRepositoryImpl implements SanctionsRepository {
  SanctionsRepositoryImpl(this._dio);

  final Dio _dio;

  List<Sanction> _items(Map<String, dynamic>? body) => [
        for (final j in (body?['items'] as List? ?? []))
          Sanction.fromJson(j as Map<String, dynamic>),
      ];

  Map<String, dynamic> _creds(AppealCredentials c) =>
      {'identifier': c.identifier, 'password': c.password};

  @override
  Future<List<Sanction>> mine() async {
    try {
      final res = await _dio.get<Map<String, dynamic>>('/sanctions/me');
      return _items(res.data);
    } catch (e) {
      throw toApiException(e);
    }
  }

  @override
  Future<void> appeal(String sanctionId, String message) async {
    try {
      await _dio.post<Object>('/appeals',
          data: {'sanctionId': sanctionId, 'message': message.trim()});
    } catch (e) {
      throw toApiException(e);
    }
  }

  @override
  Future<List<Sanction>> withCredentials(AppealCredentials c) async {
    try {
      final res = await _dio.post<Map<String, dynamic>>('/appeals/history',
          data: _creds(c), options: publicOptions());
      return _items(res.data);
    } catch (e) {
      throw toApiException(e);
    }
  }

  @override
  Future<void> appealWithCredentials(
      AppealCredentials c, String sanctionId, String message) async {
    try {
      await _dio.post<Object>('/appeals/by-credentials',
          data: {
            ..._creds(c),
            'sanctionId': sanctionId,
            'message': message.trim()
          },
          options: publicOptions());
    } catch (e) {
      throw toApiException(e);
    }
  }
}

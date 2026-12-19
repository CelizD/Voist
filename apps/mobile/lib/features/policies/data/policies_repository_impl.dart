import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../../core/providers/providers.dart';
import '../domain/policies.dart';

final policiesRepositoryProvider = Provider<PoliciesRepository>(
  (ref) => PoliciesRepositoryImpl(ref.watch(dioProvider)),
);

final communityPoliciesProvider = FutureProvider.autoDispose<CommunityPolicies>(
    (ref) => ref.watch(policiesRepositoryProvider).community());

class PoliciesRepositoryImpl implements PoliciesRepository {
  PoliciesRepositoryImpl(this._dio);

  final Dio _dio;

  @override
  Future<CommunityPolicies> community() async {
    try {
      final res = await _dio.get<Map<String, dynamic>>('/policies/community',
          options: publicOptions());
      return CommunityPolicies.fromJson(res.data!);
    } catch (e) {
      throw toApiException(e);
    }
  }
}

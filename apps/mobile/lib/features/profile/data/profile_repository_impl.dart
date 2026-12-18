import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../../core/providers/providers.dart';
import '../domain/profile.dart';

final profileRepositoryProvider = Provider<ProfileRepository>(
    (ref) => ProfileRepositoryImpl(ref.watch(dioProvider)));

class ProfileRepositoryImpl implements ProfileRepository {
  ProfileRepositoryImpl(this._dio);

  final Dio _dio;

  Future<T> _wrap<T>(Future<T> Function() call) async {
    try {
      return await call();
    } catch (e) {
      throw toApiException(e);
    }
  }

  @override
  Future<Profile> getProfile(String username) => _wrap(() async {
        final res = await _dio.get<Map<String, dynamic>>('/users/$username');
        return Profile.fromJson(res.data!);
      });

  @override
  Future<String> follow(String username) => _wrap(() async {
        final res =
            await _dio.post<Map<String, dynamic>>('/users/$username/follow');
        return res.data!['status'] as String;
      });

  @override
  Future<void> unfollow(String username) =>
      _wrap(() => _dio.delete<void>('/users/$username/follow'));

  @override
  Future<void> updateMe({String? displayName, String? bio, bool? isPrivate}) =>
      _wrap(
        () => _dio.patch<void>('/users/me', data: {
          if (displayName != null) 'displayName': displayName,
          if (bio != null) 'bio': bio,
          if (isPrivate != null) 'isPrivate': isPrivate,
        }),
      );
}

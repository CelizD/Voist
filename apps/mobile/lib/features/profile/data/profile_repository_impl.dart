import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../../core/providers/providers.dart';
import '../domain/profile.dart';

final profileRepositoryProvider = Provider<ProfileRepository>((ref) =>
    ProfileRepositoryImpl(ref.watch(dioProvider), ref.watch(plainDioProvider)));

class ProfileRepositoryImpl implements ProfileRepository {
  ProfileRepositoryImpl(this._dio, this._storage);

  final Dio _dio;
  final Dio _storage;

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

  /// URL firmada → PUT directo al almacenamiento → `complete` (el servidor comprueba que sea imagen).
  @override
  Future<void> uploadAvatar(File file, String contentType) => _wrap(() async {
        final bytes = await file.readAsBytes();
        final created = await _dio.post<Map<String, dynamic>>(
            '/users/me/avatar/upload-url',
            data: {'contentType': contentType, 'sizeBytes': bytes.length});
        final headers =
            (created.data!['headers'] as Map).cast<String, dynamic>();
        await _storage.put<void>(
          created.data!['uploadUrl'] as String,
          data: Stream<List<int>>.value(Uint8List.fromList(bytes)),
          options: Options(
              headers: {...headers, Headers.contentLengthHeader: bytes.length}),
        );
        await _dio.post<void>('/users/me/avatar/complete',
            data: {'key': created.data!['key']});
      });

  @override
  Future<void> removeAvatar() =>
      _wrap(() => _dio.delete<void>('/users/me/avatar'));

  @override
  Future<void> setVoiceBio(String? assetId) => _wrap(
        () => _dio.patch<void>('/users/me', data: {'voiceBioAssetId': assetId}),
      );
}

import 'dart:math';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../../../core/config/config.dart';
import '../../../core/network/api_client.dart';
import '../../../core/providers/providers.dart';
import '../domain/playback.dart';

/// Identificador estable de este dispositivo (la API liga la sesión OneListen a él).
abstract class DeviceIdStore {
  Future<String> get();
}

class SecureDeviceIdStore implements DeviceIdStore {
  SecureDeviceIdStore([FlutterSecureStorage? s])
      : _s = s ?? const FlutterSecureStorage();
  final FlutterSecureStorage _s;
  String? _cached;

  @override
  Future<String> get() async {
    if (_cached != null) return _cached!;
    var id = await _s.read(key: 'voist.device');
    if (id == null) {
      final r = Random.secure();
      id = List.generate(
          16, (_) => r.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
      await _s.write(key: 'voist.device', value: id);
    }
    return _cached = id;
  }
}

final deviceIdStoreProvider =
    Provider<DeviceIdStore>((ref) => SecureDeviceIdStore());

final playbackRepositoryProvider = Provider<PlaybackRepository>(
  (ref) => PlaybackRepositoryImpl(
      ref.watch(dioProvider), ref.watch(deviceIdStoreProvider)),
);

class PlaybackRepositoryImpl implements PlaybackRepository {
  PlaybackRepositoryImpl(this._dio, this._device);

  final Dio _dio;
  final DeviceIdStore _device;

  Future<T> _guard<T>(Future<T> Function() f) async {
    try {
      return await f();
    } catch (e) {
      throw toApiException(e);
    }
  }

  @override
  Future<ListenGrant> play(String postId,
          {bool autoplay = false, bool confirmed = false}) =>
      _guard(() async {
        final res =
            await _dio.post<Map<String, dynamic>>('/posts/$postId/play', data: {
          'deviceId': await _device.get(),
          if (autoplay) 'autoplay': true,
          if (confirmed) 'confirmed': true,
        });
        return ListenGrant.fromJson(res.data!, apiBaseUrl);
      });

  @override
  Future<void> heartbeat(String sessionId, int positionMs) => _guard(() async {
        await _dio.post<void>('/playback/$sessionId/heartbeat',
            data: {'deviceId': await _device.get(), 'positionMs': positionMs});
      });

  @override
  Future<void> pause(String sessionId) => _guard(() async {
        await _dio.post<void>('/playback/$sessionId/pause',
            data: {'deviceId': await _device.get()});
      });

  @override
  Future<bool> finish(String sessionId) async {
    try {
      await _dio.post<void>('/playback/$sessionId/finish',
          data: {'deviceId': await _device.get()});
      return true;
    } catch (e) {
      final err = toApiException(e);
      if (err.code == PlaybackCodes.notFinished) return false;
      throw err;
    }
  }
}

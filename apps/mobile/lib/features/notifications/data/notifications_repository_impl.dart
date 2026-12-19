import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../../core/providers/providers.dart';
import '../domain/notifications.dart';

final notificationsRepositoryProvider = Provider<NotificationsRepository>(
    (ref) => NotificationsRepositoryImpl(ref.watch(dioProvider)));

class NotificationsRepositoryImpl implements NotificationsRepository {
  NotificationsRepositoryImpl(this._dio);

  final Dio _dio;

  Future<T> _wrap<T>(Future<T> Function() f) async {
    try {
      return await f();
    } catch (e) {
      throw toApiException(e);
    }
  }

  @override
  Future<NotificationPrefs> preferences() => _wrap(() async {
        final res =
            await _dio.get<Map<String, dynamic>>('/notifications/preferences');
        return NotificationPrefs.fromJson(res.data!);
      });

  @override
  Future<NotificationPrefs> savePreferences(NotificationPrefs p,
          {required int utcOffsetMin}) =>
      _wrap(() async {
        final res = await _dio
            .put<Map<String, dynamic>>('/notifications/preferences', data: {
          'follows': p.follows,
          'likes': p.likes,
          'replies': p.replies,
          'mentions': p.mentions,
          'messages': p.messages,
          'push': p.push,
          'quietStart': p.quietStart,
          'quietEnd': p.quietEnd,
          'utcOffsetMin': utcOffsetMin,
        });
        return NotificationPrefs.fromJson(res.data!);
      });

  @override
  Future<NotificationPage> page({String? cursor}) => _wrap(() async {
        final res = await _dio.get<Map<String, dynamic>>('/notifications',
            queryParameters: {
              'limit': 30,
              if (cursor != null) 'cursor': cursor
            });
        return NotificationPage.fromJson(res.data!);
      });

  @override
  Future<int> unreadCount() => _wrap(() async {
        final res =
            await _dio.get<Map<String, dynamic>>('/notifications/unread-count');
        return (res.data!['count'] as num).toInt();
      });

  @override
  Future<void> markRead({List<String>? ids}) => _wrap(() => _dio
      .post<void>('/notifications/read', data: {if (ids != null) 'ids': ids}));

  @override
  Future<void> registerDevice(String token, String platform) =>
      _wrap(() => _dio.post<void>('/notifications/devices',
          data: {'token': token, 'platform': platform}));

  @override
  Future<void> removeDevice(String token) =>
      _wrap(() => _dio.delete<void>('/notifications/devices',
          queryParameters: {'token': token}));
}

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../../core/providers/providers.dart';
import '../domain/chats.dart';

final chatsRepositoryProvider = Provider<ChatsRepository>(
    (ref) => ChatsRepositoryImpl(ref.watch(dioProvider)));

class ChatsRepositoryImpl implements ChatsRepository {
  ChatsRepositoryImpl(this._dio);

  final Dio _dio;

  Future<T> _guard<T>(Future<T> Function() f) async {
    try {
      return await f();
    } catch (e) {
      throw toApiException(e);
    }
  }

  @override
  Future<ConversationPage> conversations(
          {String? cursor, bool archived = false}) =>
      _guard(() async {
        final r = await _dio
            .get<Map<String, dynamic>>('/conversations', queryParameters: {
          'limit': 30,
          if (archived) 'archived': 'true',
          if (cursor != null) 'cursor': cursor
        });
        return ConversationPage.fromJson(r.data!);
      });

  @override
  Future<void> setSettings(String conversationId,
          {bool? muted, bool? archived}) =>
      _guard(() =>
          _dio.patch<Object>('/conversations/$conversationId/settings', data: {
            if (muted != null) 'muted': muted,
            if (archived != null) 'archived': archived,
          }));

  @override
  Future<ConversationPage> requests({String? cursor}) => _guard(() async {
        final r = await _dio.get<Map<String, dynamic>>(
            '/conversations/requests',
            queryParameters: {
              'limit': 30,
              if (cursor != null) 'cursor': cursor
            });
        return ConversationPage.fromJson(r.data!);
      });

  @override
  Future<void> accept(String conversationId) =>
      _guard(() => _dio.post<Object>('/conversations/$conversationId/accept'));

  @override
  Future<void> decline(String conversationId) =>
      _guard(() => _dio.post<Object>('/conversations/$conversationId/decline'));

  @override
  Future<int> unreadCount() => _guard(() async {
        final r =
            await _dio.get<Map<String, dynamic>>('/conversations/unread-count');
        return (r.data!['count'] as num).toInt() +
            ((r.data!['requests'] as num?)?.toInt() ?? 0);
      });

  @override
  Future<ConversationSummary> open(String username) => _guard(() async {
        final r = await _dio.post<Map<String, dynamic>>('/conversations',
            data: {'username': username});
        return ConversationSummary.fromJson({
          'id': r.data!['id'],
          'with': r.data!['with'],
          'state': r.data!['state']
        });
      });

  @override
  Future<MessagePage> messages(String conversationId, {String? cursor}) =>
      _guard(() async {
        final r = await _dio.get<Map<String, dynamic>>(
            '/conversations/$conversationId/messages',
            queryParameters: {
              'limit': 30,
              if (cursor != null) 'cursor': cursor
            });
        return MessagePage.fromJson(r.data!);
      });

  @override
  Future<ChatMessage> send(String conversationId, String assetId,
          {String? clientId, String? replyToId}) =>
      _guard(() async {
        final r = await _dio.post<Map<String, dynamic>>(
            '/conversations/$conversationId/messages',
            data: {
              'assetId': assetId,
              if (clientId != null) 'clientId': clientId,
              if (replyToId != null) 'replyToId': replyToId,
            });
        return ChatMessage.fromJson(r.data!);
      });

  @override
  Future<void> markRead(String conversationId) =>
      _guard(() => _dio.post<void>('/conversations/$conversationId/read'));

  @override
  Future<void> delete(String messageId) =>
      _guard(() => _dio.delete<void>('/messages/$messageId'));

  @override
  Future<String> playUrl(String messageId) => _guard(() async {
        final r =
            await _dio.post<Map<String, dynamic>>('/messages/$messageId/play');
        return r.data!['url'] as String;
      });
}

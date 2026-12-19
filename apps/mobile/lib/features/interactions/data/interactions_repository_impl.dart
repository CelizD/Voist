import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../../core/providers/providers.dart';
import '../../posts/domain/post.dart';
import '../domain/interactions.dart';

final interactionsRepositoryProvider = Provider<InteractionsRepository>(
  (ref) => InteractionsRepositoryImpl(ref.watch(dioProvider)),
);

class InteractionsRepositoryImpl implements InteractionsRepository {
  InteractionsRepositoryImpl(this._dio);

  final Dio _dio;

  Future<T> _guard<T>(Future<T> Function() f) async {
    try {
      return await f();
    } catch (e) {
      throw toApiException(e);
    }
  }

  @override
  Future<void> save(String postId) =>
      _guard(() => _dio.post<Object>('/posts/$postId/save'));

  @override
  Future<void> unsave(String postId) =>
      _guard(() => _dio.delete<Object>('/posts/$postId/save'));

  @override
  Future<PostPage> saved({String? cursor}) => _guard(() async {
        final r = await _dio.get<Map<String, dynamic>>('/users/me/saved',
            queryParameters: {
              'limit': 20,
              if (cursor != null) 'cursor': cursor
            });
        return PostPage.fromJson(r.data!);
      });

  @override
  Future<int> like(String postId) => _guard(() async {
        final r = await _dio.post<Map<String, dynamic>>('/posts/$postId/like');
        return r.data!['likes'] as int;
      });

  @override
  Future<int> unlike(String postId) => _guard(() async {
        final r =
            await _dio.delete<Map<String, dynamic>>('/posts/$postId/like');
        return r.data!['likes'] as int;
      });

  @override
  Future<ReplyPage> replies(String postId,
          {String? cursor, bool top = false}) =>
      _guard(() async {
        final r = await _dio.get<Map<String, dynamic>>('/posts/$postId/replies',
            queryParameters: {
              'limit': 20,
              if (top) 'sort': 'top',
              if (cursor != null) 'cursor': cursor
            });
        return ReplyPage.fromJson(r.data!);
      });

  @override
  Future<Reply> createReply(String postId, String assetId) => _guard(() async {
        final r = await _dio.post<Map<String, dynamic>>(
            '/posts/$postId/replies',
            data: {'assetId': assetId});
        return Reply.fromJson(r.data!);
      });

  @override
  Future<void> deleteReply(String replyId) => _guard(() async {
        await _dio.delete<void>('/replies/$replyId');
      });

  @override
  Future<ReplyContext> replyContext(String replyId) => _guard(() async {
        final r = await _dio.get<Map<String, dynamic>>('/replies/$replyId');
        return ReplyContext.fromJson(r.data!);
      });

  @override
  Future<int> likeReply(String replyId) => _guard(() async {
        final r =
            await _dio.post<Map<String, dynamic>>('/replies/$replyId/like');
        return r.data!['likes'] as int;
      });

  @override
  Future<int> unlikeReply(String replyId) => _guard(() async {
        final r =
            await _dio.delete<Map<String, dynamic>>('/replies/$replyId/like');
        return r.data!['likes'] as int;
      });

  @override
  Future<ReplyPage> thread(String replyId, {String? cursor}) =>
      _guard(() async {
        final r = await _dio.get<Map<String, dynamic>>(
            '/replies/$replyId/replies',
            queryParameters: {
              'limit': 20,
              if (cursor != null) 'cursor': cursor
            });
        return ReplyPage.fromJson(r.data!);
      });

  @override
  Future<Reply> createThreadReply(String replyId, String assetId) =>
      _guard(() async {
        final r = await _dio.post<Map<String, dynamic>>(
            '/replies/$replyId/replies',
            data: {'assetId': assetId});
        return Reply.fromJson(r.data!);
      });

  @override
  Future<String> replyUrl(String replyId) => _guard(() async {
        final r =
            await _dio.post<Map<String, dynamic>>('/replies/$replyId/play');
        return r.data!['url'] as String;
      });
}

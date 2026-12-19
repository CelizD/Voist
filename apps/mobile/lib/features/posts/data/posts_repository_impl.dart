import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../../core/providers/providers.dart';
import '../domain/post.dart';

final postsRepositoryProvider = Provider<PostsRepository>(
    (ref) => PostsRepositoryImpl(ref.watch(dioProvider)));

class PostsRepositoryImpl implements PostsRepository {
  PostsRepositoryImpl(this._dio);

  final Dio _dio;

  @override
  Future<Post> get(String id) async {
    try {
      final res = await _dio.get<Map<String, dynamic>>('/posts/$id');
      return Post.fromJson(res.data!);
    } catch (e) {
      throw toApiException(e);
    }
  }

  @override
  Future<PostPage> listByUser(String username, {String? cursor}) async {
    try {
      final res = await _dio.get<Map<String, dynamic>>(
        '/users/$username/posts',
        queryParameters: {'limit': 20, if (cursor != null) 'cursor': cursor},
      );
      return PostPage.fromJson(res.data!);
    } catch (e) {
      throw toApiException(e);
    }
  }

  @override
  Future<Post> echo(String originalId, {required String assetId}) async {
    try {
      final res = await _dio
          .post<Map<String, dynamic>>('/posts/$originalId/echo', data: {
        'assetId': assetId,
        'audience': 'PUBLIC',
        'listenMode': 'UNLIMITED',
      });
      return Post.fromJson(res.data!);
    } catch (e) {
      throw toApiException(e);
    }
  }

  @override
  Future<Post> create({
    required String assetId,
    String? title,
    String? description,
    String? category,
    required String audience,
    required String listenMode,
    String replyPolicy = 'EVERYONE',
  }) async {
    try {
      String? clean(String? s) =>
          (s == null || s.trim().isEmpty) ? null : s.trim();
      final res = await _dio.post<Map<String, dynamic>>('/posts', data: {
        'assetId': assetId,
        if (clean(title) != null) 'title': clean(title),
        if (clean(description) != null) 'description': clean(description),
        if (category != null) 'category': category,
        'audience': audience,
        'listenMode': listenMode,
        'replyPolicy': replyPolicy,
      });
      return Post.fromJson(res.data!);
    } catch (e) {
      throw toApiException(e);
    }
  }
}

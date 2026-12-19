import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../../core/providers/providers.dart';
import '../../posts/domain/post.dart';

enum FeedKind { following, discover }

abstract class FeedRepository {
  Future<PostPage> page(FeedKind kind, {String? cursor, String? category});
}

final feedRepositoryProvider = Provider<FeedRepository>(
    (ref) => FeedRepositoryImpl(ref.watch(dioProvider)));

class FeedRepositoryImpl implements FeedRepository {
  FeedRepositoryImpl(this._dio);

  final Dio _dio;

  @override
  Future<PostPage> page(FeedKind kind,
      {String? cursor, String? category}) async {
    try {
      final res = await _dio.get<Map<String, dynamic>>(
        kind == FeedKind.following ? '/feed/following' : '/feed/discover',
        queryParameters: {
          'limit': 20,
          if (cursor != null) 'cursor': cursor,
          if (category != null && kind == FeedKind.discover)
            'category': category,
        },
      );
      return PostPage.fromJson(res.data!);
    } catch (e) {
      throw toApiException(e);
    }
  }
}

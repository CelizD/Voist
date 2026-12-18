import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../posts/data/posts_repository_impl.dart';
import '../../posts/domain/post.dart';
import '../data/profile_repository_impl.dart';
import '../domain/profile.dart';

final profileProvider = FutureProvider.autoDispose.family<Profile, String>(
  (ref, username) => ref.watch(profileRepositoryProvider).getProfile(username),
);

final userPostsProvider = AsyncNotifierProvider.autoDispose
    .family<UserPostsController, PostPage, String>(
  UserPostsController.new,
);

/// Publicaciones de un perfil con paginación por cursor.
class UserPostsController
    extends AutoDisposeFamilyAsyncNotifier<PostPage, String> {
  @override
  Future<PostPage> build(String arg) =>
      ref.watch(postsRepositoryProvider).listByUser(arg);

  Future<void> loadMore() async {
    final current = state.valueOrNull;
    if (current == null || current.nextCursor == null) return;
    final next = await ref
        .read(postsRepositoryProvider)
        .listByUser(arg, cursor: current.nextCursor);
    state =
        AsyncData(PostPage([...current.items, ...next.items], next.nextCursor));
  }
}

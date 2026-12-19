import 'dart:io';
import 'dart:async';

import 'package:voist/core/network/api_client.dart';
import 'package:voist/features/auth/domain/auth.dart';
import 'package:voist/features/feed/data/feed_repository.dart';
import 'package:voist/features/posts/domain/post.dart';
import 'package:voist/features/profile/domain/profile.dart';
import 'package:voist/features/recorder/data/recorder_service.dart';

const ana =
    AuthUser(id: 'u1', username: 'ana', role: 'USER', emailVerified: false);

class FakeAuthRepository implements AuthRepository {
  FakeAuthRepository({this.restored});

  AuthUser? restored;
  Object? loginError;
  Object? registerError;
  int logins = 0;
  int registers = 0;
  int logouts = 0;
  Map<String, String>? lastRegister;

  @override
  Future<AuthUser> login(String identifier, String password) async {
    logins++;
    if (loginError != null) throw loginError!;
    return ana;
  }

  @override
  Future<AuthUser> register({
    required String email,
    required String username,
    required String password,
    required String birthDate,
  }) async {
    registers++;
    lastRegister = {
      'email': email,
      'username': username,
      'password': password,
      'birthDate': birthDate,
    };
    if (registerError != null) throw registerError!;
    return ana;
  }

  Object? socialError;
  bool needsTerms = false;
  final socialCalls = <String>[];
  bool? lastAcceptTerms;
  String? lastBirthDate;

  @override
  Future<AuthUser> socialLogin(String provider, String idToken,
      {bool acceptTerms = false, String? birthDate}) async {
    socialCalls.add('$provider:$idToken');
    lastAcceptTerms = acceptTerms;
    lastBirthDate = birthDate;
    if (socialError != null) throw socialError!;
    if (needsTerms && !acceptTerms) {
      throw const ApiException('TERMS_REQUIRED',
          status: 400, code: 'TERMS_REQUIRED');
    }
    return ana;
  }

  @override
  Future<AuthUser?> restore() async => restored;

  @override
  Future<void> logout() async => logouts++;
}

Map<String, dynamic> profileJson({
  String username = 'bob',
  String relationship = 'NONE',
  bool isSelf = false,
  int followers = 3,
  String? displayName = 'Bob Rivera',
  String? bio = 'Hola',
}) =>
    {
      'id': 'id-$username',
      'username': username,
      'displayName': displayName,
      'bio': bio,
      'isPrivate': false,
      'hasAvatar': false,
      'hasVoiceBio': false,
      'followersCount': followers,
      'followingCount': 7,
      'relationship': relationship,
      'isSelf': isSelf,
      'shareUrl': 'https://voist.app/u/$username',
    };

Map<String, dynamic> postJson(
        {String id = 'p1',
        String? title = 'Mi historia',
        bool pinned = false}) =>
    {
      'id': id,
      'author': {'id': 'id-bob', 'username': 'bob', 'displayName': null},
      'title': title,
      'description': null,
      'category': 'historias',
      'hashtags': ['voist'],
      'audience': 'PUBLIC',
      'listenMode': 'ONE_LISTEN',
      'durationMs': 83000,
      'waveform': [10, 50, 100, 40],
      'pinned': pinned,
      'counts': {'plays': 2, 'likes': 1, 'replies': 0},
    };

class FakeProfileRepository implements ProfileRepository {
  FakeProfileRepository(this.profile);

  Map<String, dynamic> profile;
  Object? getError;
  final List<String> calls = [];
  Map<String, Object?>? lastUpdate;
  Object? avatarError;
  String? lastAvatarType;
  bool? lastAvatarRemoved;
  Object? voiceBioArg = 'unset';
  Object? voiceBioError;

  @override
  Future<Profile> getProfile(String username) async {
    if (getError != null) throw getError!;
    return Profile.fromJson(profile);
  }

  @override
  Future<String> follow(String username) async {
    calls.add('follow');
    profile = {
      ...profile,
      'relationship': 'ACCEPTED',
      'followersCount': (profile['followersCount'] as int) + 1
    };
    return 'ACCEPTED';
  }

  @override
  Future<void> unfollow(String username) async {
    calls.add('unfollow');
    profile = {
      ...profile,
      'relationship': 'NONE',
      'followersCount': (profile['followersCount'] as int) - 1
    };
  }

  @override
  Future<void> updateMe(
      {String? displayName, String? bio, bool? isPrivate}) async {
    calls.add('update');
    lastUpdate = {
      'displayName': displayName,
      'bio': bio,
      'isPrivate': isPrivate
    };
    profile = {...profile, 'displayName': displayName, 'bio': bio};
  }

  @override
  Future<void> uploadAvatar(File file, String contentType) async {
    if (avatarError != null) throw avatarError!;
    calls.add('avatar');
    lastAvatarType = contentType;
    profile = {
      ...profile,
      'hasAvatar': true,
      'avatarUrl': 'https://s3.test/avatar.png?sig=1'
    };
  }

  @override
  Future<void> removeAvatar() async {
    calls.add('remove-avatar');
    profile = {...profile, 'hasAvatar': false, 'avatarUrl': null};
  }

  @override
  Future<void> setVoiceBio(String? assetId) async {
    if (voiceBioError != null) throw voiceBioError!;
    calls.add('voice-bio');
    voiceBioArg = assetId;
    profile = {
      ...profile,
      'hasVoiceBio': assetId != null,
      'voiceBio': assetId == null
          ? null
          : {'url': 'https://s3.test/bio.m4a?sig=1', 'durationMs': 12000},
    };
  }
}

class FakePostsRepository implements PostsRepository {
  FakePostsRepository({List<Map<String, dynamic>>? pages})
      : pages = pages ?? [];

  /// Cada elemento es una página (`items`, `nextCursor`).
  final List<Map<String, dynamic>> pages;
  Object? createError;
  final List<Map<String, Object?>> created = [];
  final List<String?> cursors = [];

  Object? getError;
  final List<String> gets = [];

  @override
  Future<Post> get(String id) async {
    gets.add(id);
    if (getError != null) throw getError!;
    return Post.fromJson({...postJson(), 'id': id});
  }

  @override
  Future<PostPage> listByUser(String username, {String? cursor}) async {
    cursors.add(cursor);
    if (pages.isEmpty) return const PostPage([], null);
    final i = cursor == null ? 0 : int.parse(cursor);
    return PostPage.fromJson(pages[i]);
  }

  final List<String> echoed = [];

  @override
  Future<Post> echo(String originalId, {required String assetId}) async {
    if (createError != null) throw createError!;
    echoed.add('$originalId:$assetId');
    return Post.fromJson(postJson());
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
    if (createError != null) throw createError!;
    created.add({
      'assetId': assetId,
      'title': title,
      'description': description,
      'category': category,
      'audience': audience,
      'listenMode': listenMode,
      'replyPolicy': replyPolicy,
    });
    return Post.fromJson(postJson());
  }
}

class FakeRecorder implements RecorderService {
  bool permission = true;
  Object? startError;
  String? stopResult = '/tmp/rec.m4a';
  final List<String> calls = [];
  final StreamController<double> level = StreamController<double>.broadcast();

  @override
  Future<bool> ensurePermission() async => permission;

  @override
  Future<void> start(String path) async {
    if (startError != null) throw startError!;
    calls.add('start:$path');
  }

  @override
  Future<void> pause() async => calls.add('pause');

  @override
  Future<void> resume() async => calls.add('resume');

  @override
  Future<String?> stop() async {
    calls.add('stop');
    return stopResult;
  }

  @override
  Future<void> cancel() async => calls.add('cancel');

  @override
  Stream<double> get levels => level.stream;

  @override
  Future<void> dispose() async {}
}

/// Feed falso: cada tipo/categoría tiene sus páginas (`items`, `nextCursor`).
class FakeFeedRepository implements FeedRepository {
  final Map<String, List<Map<String, dynamic>>> pages = {};
  final List<String> calls = [];
  Object? error;
  Object? moreError;

  @override
  Future<PostPage> page(FeedKind kind,
      {String? cursor, String? category}) async {
    calls.add('${kind.name}:${category ?? '-'}:${cursor ?? '-'}');
    if (cursor != null && moreError != null) throw moreError!;
    if (error != null && cursor == null) throw error!;
    final list = pages['${kind.name}:${category ?? '-'}'] ?? const [];
    if (list.isEmpty) return const PostPage([], null);
    return PostPage.fromJson(list[cursor == null ? 0 : int.parse(cursor)]);
  }
}

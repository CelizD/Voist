class Profile {
  const Profile({
    required this.id,
    required this.username,
    required this.displayName,
    required this.bio,
    required this.isPrivate,
    required this.hasAvatar,
    required this.hasVoiceBio,
    required this.followersCount,
    required this.followingCount,
    required this.relationship,
    required this.isSelf,
    required this.shareUrl,
  });

  factory Profile.fromJson(Map<String, dynamic> j) => Profile(
        id: j['id'] as String,
        username: j['username'] as String,
        displayName: j['displayName'] as String?,
        bio: j['bio'] as String?,
        isPrivate: j['isPrivate'] as bool? ?? false,
        hasAvatar: j['hasAvatar'] as bool? ?? false,
        hasVoiceBio: j['hasVoiceBio'] as bool? ?? false,
        followersCount: j['followersCount'] as int? ?? 0,
        followingCount: j['followingCount'] as int? ?? 0,
        relationship: j['relationship'] as String? ?? 'NONE',
        isSelf: j['isSelf'] as bool? ?? false,
        shareUrl: j['shareUrl'] as String? ?? '',
      );

  final String id;
  final String username;
  final String? displayName;
  final String? bio;
  final bool isPrivate;
  final bool hasAvatar;
  final bool hasVoiceBio;
  final int followersCount;
  final int followingCount;

  /// `NONE`, `PENDING` (solicitud enviada) o `ACCEPTED` (siguiendo).
  final String relationship;
  final bool isSelf;
  final String shareUrl;

  String get name =>
      (displayName?.trim().isNotEmpty ?? false) ? displayName! : username;
  bool get following => relationship == 'ACCEPTED';
  bool get requested => relationship == 'PENDING';
}

abstract class ProfileRepository {
  Future<Profile> getProfile(String username);

  /// Devuelve el estado resultante (`ACCEPTED` o `PENDING` si el perfil es privado).
  Future<String> follow(String username);
  Future<void> unfollow(String username);
  Future<void> updateMe({String? displayName, String? bio, bool? isPrivate});
}

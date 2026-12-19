import 'dart:io';

/// Bio de voz de un perfil: audio con URL firmada de corta vida.
class VoiceBio {
  const VoiceBio({required this.url, required this.durationMs});

  factory VoiceBio.fromJson(Map<String, dynamic> j) => VoiceBio(
        url: j['url'] as String,
        durationMs: (j['durationMs'] as num?)?.toInt() ?? 0,
      );

  final String url;
  final int durationMs;
  Duration get duration => Duration(milliseconds: durationMs);
}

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
    this.avatarUrl,
    this.voiceBio,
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
        avatarUrl: j['avatarUrl'] as String?,
        voiceBio: j['voiceBio'] == null
            ? null
            : VoiceBio.fromJson((j['voiceBio'] as Map).cast<String, dynamic>()),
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

  /// URL firmada de la foto (caduca en una hora); `null` si no tiene.
  final String? avatarUrl;
  final VoiceBio? voiceBio;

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

  /// Sube [file] como foto de perfil (JPEG, PNG o WebP, máx. 2 MB).
  Future<void> uploadAvatar(File file, String contentType);
  Future<void> removeAvatar();

  /// Fija la bio de voz con un audio VOICE_BIO ya procesado; `null` la quita.
  Future<void> setVoiceBio(String? assetId);
}

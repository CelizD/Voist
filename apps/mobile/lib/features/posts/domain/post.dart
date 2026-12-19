/// Tarjeta del original en un Echo (F08.06). Sin audio: para oírlo se abre la publicación original.
class EchoOrigin {
  const EchoOrigin({
    required this.id,
    this.title,
    this.authorUsername,
    this.authorName,
    this.durationMs = 0,
    this.oneListen = false,
    this.unavailable = false,
  });

  factory EchoOrigin.fromJson(Map<String, dynamic> j) {
    final a = (j['author'] as Map?)?.cast<String, dynamic>();
    return EchoOrigin(
      id: j['id'] as String,
      title: j['title'] as String?,
      authorUsername: a?['username'] as String?,
      authorName: a?['displayName'] as String?,
      durationMs: j['durationMs'] as int? ?? 0,
      oneListen: j['listenMode'] == 'ONE_LISTEN',
      unavailable: j['unavailable'] as bool? ?? false,
    );
  }

  final String id;
  final String? title;
  final String? authorUsername;
  final String? authorName;
  final int durationMs;
  final bool oneListen;

  /// Se borró o ya no puedo verlo.
  final bool unavailable;
}

class Post {
  const Post({
    required this.id,
    required this.authorUsername,
    required this.title,
    required this.description,
    required this.category,
    required this.hashtags,
    required this.audience,
    required this.listenMode,
    required this.durationMs,
    required this.waveform,
    required this.pinned,
    required this.plays,
    required this.likes,
    required this.replies,
    this.authorName,
    this.liked = false,
    this.listened = false,
    this.locked = false,
    this.replyPolicy = 'EVERYONE',
    this.mentions = const [],
    this.saved = false,
    this.canReply = true,
    this.echoes = 0,
    this.echoOf,
  });

  factory Post.fromJson(Map<String, dynamic> j) {
    final counts = (j['counts'] as Map?)?.cast<String, dynamic>() ?? const {};
    return Post(
      id: j['id'] as String,
      authorUsername: (j['author'] as Map)['username'] as String,
      title: j['title'] as String?,
      description: j['description'] as String?,
      category: j['category'] as String?,
      hashtags: ((j['hashtags'] as List?) ?? const []).cast<String>(),
      audience: j['audience'] as String? ?? 'PUBLIC',
      listenMode: j['listenMode'] as String? ?? 'UNLIMITED',
      durationMs: j['durationMs'] as int? ?? 0,
      waveform: ((j['waveform'] as List?) ?? const [])
          .map((e) => (e as num).toInt())
          .toList(),
      pinned: j['pinned'] as bool? ?? false,
      plays: counts['plays'] as int? ?? 0,
      likes: counts['likes'] as int? ?? 0,
      replies: counts['replies'] as int? ?? 0,
      echoes: counts['echoes'] as int? ?? 0,
      echoOf: j['echoOf'] == null
          ? null
          : EchoOrigin.fromJson((j['echoOf'] as Map).cast<String, dynamic>()),
      authorName: (j['author'] as Map)['displayName'] as String?,
      // Solo llega en los feeds: lo que la persona ya hizo con la publicación.
      liked: ((j['viewer'] as Map?)?['liked'] as bool?) ?? false,
      listened: ((j['viewer'] as Map?)?['listened'] as bool?) ?? false,
      locked: ((j['viewer'] as Map?)?['locked'] as bool?) ?? false,
      saved: ((j['viewer'] as Map?)?['saved'] as bool?) ?? false,
      // Sin dato (listas de perfil) se asume que sí: el servidor decide al responder.
      canReply: ((j['viewer'] as Map?)?['canReply'] as bool?) ?? true,
      replyPolicy: j['replyPolicy'] as String? ?? 'EVERYONE',
      mentions: ((j['mentions'] as List?) ?? const []).cast<String>(),
    );
  }

  final String id;
  final String authorUsername;
  final String? title;
  final String? description;
  final String? category;
  final List<String> hashtags;
  final String audience;
  final String listenMode;
  final int durationMs;
  final List<int> waveform;
  final bool pinned;
  final int plays;
  final int likes;
  final int replies;

  /// Cuántas personas la compartieron con una reflexión, y (si esta es un Echo) de qué publicación.
  final int echoes;
  final EchoOrigin? echoOf;
  final String? authorName;
  final bool listened;

  /// Si la persona le dio me gusta (solo llega con sesión).
  final bool liked;

  /// Quién puede responder (`EVERYONE`, `FOLLOWERS`, `NOBODY`) y si esta persona puede ahora.
  final String replyPolicy;
  final bool canReply;

  /// Usernames mencionados con @ en la descripción.
  final List<String> mentions;

  /// Si la persona la guardó (solo llega con sesión).
  final bool saved;

  /// OneListen que esta persona ya consumió o dejó caducar: se muestra bloqueado.
  final bool locked;

  String get authorLabel =>
      (authorName?.isNotEmpty ?? false) ? authorName! : authorUsername;

  bool get oneListen => listenMode == 'ONE_LISTEN';
  Duration get duration => Duration(milliseconds: durationMs);
}

class PostPage {
  const PostPage(this.items, this.nextCursor);

  factory PostPage.fromJson(Map<String, dynamic> j) => PostPage(
        (j['items'] as List)
            .map((e) => Post.fromJson(e as Map<String, dynamic>))
            .toList(),
        j['nextCursor'] as String?,
      );

  final List<Post> items;
  final String? nextCursor;
}

/// Audiencias y categorías válidas en la API (se validan de nuevo en el servidor).
const audienceLabels = {
  'PUBLIC': 'Público',
  'FOLLOWERS': 'Seguidores',
  'CLOSE_CIRCLE': 'Círculo cercano',
  'PRIVATE': 'Solo yo',
};

const replyPolicyLabels = {
  'EVERYONE': 'Todos',
  'FOLLOWERS': 'Solo quienes me siguen',
  'NOBODY': 'Nadie',
};

const categories = [
  'reflexiones',
  'historias',
  'musica',
  'humor',
  'noticias',
  'educacion',
  'deportes',
  'tecnologia',
  'otros',
];

String formatDuration(Duration d) {
  final m = d.inMinutes.remainder(60).toString().padLeft(1, '0');
  final s = d.inSeconds.remainder(60).toString().padLeft(2, '0');
  return '$m:$s';
}

abstract class PostsRepository {
  Future<Post> get(String id);
  Future<PostPage> listByUser(String username, {String? cursor});
  Future<Post> create({
    required String assetId,
    String? title,
    String? description,
    String? category,
    required String audience,
    required String listenMode,
    String replyPolicy = 'EVERYONE',
  });

  /// Comparte la publicación [originalId] con una reflexión de voz (audio ya subido).
  Future<Post> echo(String originalId, {required String assetId});
}

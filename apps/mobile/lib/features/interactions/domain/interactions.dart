import '../../posts/domain/post.dart';

class Reply {
  const Reply({
    required this.id,
    required this.postId,
    required this.authorId,
    required this.authorUsername,
    required this.authorName,
    required this.durationMs,
    required this.waveform,
    this.parentId,
    this.depth = 0,
    this.likes = 0,
    this.replies = 0,
    this.liked = false,
  });

  factory Reply.fromJson(Map<String, dynamic> j) {
    final a = j['author'] as Map;
    return Reply(
      id: j['id'] as String,
      postId: j['postId'] as String,
      authorId: a['id'] as String,
      authorUsername: a['username'] as String,
      authorName: (a['displayName'] as String?)?.trim().isNotEmpty == true
          ? a['displayName'] as String
          : a['username'] as String,
      durationMs: (j['durationMs'] as num?)?.toInt() ?? 0,
      waveform: ((j['waveform'] as List?) ?? const [])
          .map((e) => (e as num).toInt())
          .toList(),
      parentId: j['parentId'] as String?,
      depth: (j['depth'] as num?)?.toInt() ?? 0,
      likes: ((j['counts'] as Map?)?['likes'] as num?)?.toInt() ?? 0,
      replies: ((j['counts'] as Map?)?['replies'] as num?)?.toInt() ?? 0,
      liked: (j['viewer'] as Map?)?['liked'] as bool? ?? false,
    );
  }

  final String id;
  final String postId;
  final String authorId;
  final String authorUsername;
  final String authorName;
  final int durationMs;
  final List<int> waveform;

  /// Respuesta principal de la que cuelga (nula si lo es ella).
  final String? parentId;

  /// Nivel en el hilo (0 = respuesta a la publicación).
  final int depth;
  final int likes;

  /// Cuántas respuestas tiene su hilo.
  final int replies;
  final bool liked;

  Duration get duration => Duration(milliseconds: durationMs);
}

/// Una respuesta con a quién contestaba y de qué publicación es.
class ReplyContext {
  const ReplyContext(
      {required this.reply,
      this.parent,
      required this.postId,
      required this.postTitle,
      required this.postAuthorId});

  factory ReplyContext.fromJson(Map<String, dynamic> j) {
    final post = (j['post'] as Map).cast<String, dynamic>();
    return ReplyContext(
      reply: Reply.fromJson((j['reply'] as Map).cast<String, dynamic>()),
      parent: j['parent'] == null
          ? null
          : Reply.fromJson((j['parent'] as Map).cast<String, dynamic>()),
      postId: post['id'] as String,
      postTitle: post['title'] as String?,
      postAuthorId: post['authorId'] as String,
    );
  }

  final Reply reply;
  final Reply? parent;
  final String postId;
  final String? postTitle;
  final String postAuthorId;
}

class ReplyPage {
  const ReplyPage(this.items, this.nextCursor);

  factory ReplyPage.fromJson(Map<String, dynamic> j) => ReplyPage(
        (j['items'] as List)
            .map((e) => Reply.fromJson(e as Map<String, dynamic>))
            .toList(),
        j['nextCursor'] as String?,
      );

  final List<Reply> items;
  final String? nextCursor;
}

abstract class InteractionsRepository {
  Future<void> save(String postId);
  Future<void> unsave(String postId);

  /// Publicaciones guardadas (la última guardada primero).
  Future<PostPage> saved({String? cursor});

  /// Devuelve el total de me gusta que informa el servidor.
  Future<int> like(String postId);
  Future<int> unlike(String postId);

  /// [top] ordena por más gustadas; si no, cronológico.
  Future<ReplyPage> replies(String postId, {String? cursor, bool top = false});
  Future<Reply> createReply(String postId, String assetId);
  Future<void> deleteReply(String replyId);

  /// Me gusta en una respuesta; devuelve el total del servidor.
  Future<int> likeReply(String replyId);
  Future<int> unlikeReply(String replyId);

  /// Una respuesta con su contexto (para abrirla desde un aviso).
  Future<ReplyContext> replyContext(String replyId);

  /// Respuestas directas a una respuesta (cronológico, paginado).
  Future<ReplyPage> thread(String replyId, {String? cursor});

  /// Responde a una respuesta (cuelga de la principal del hilo).
  Future<Reply> createThreadReply(String replyId, String assetId);

  /// URL firmada de corta vida para oír una respuesta.
  Future<String> replyUrl(String replyId);
}

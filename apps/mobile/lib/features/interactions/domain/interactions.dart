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
  final int likes;

  /// Cuántas respuestas tiene su hilo.
  final int replies;
  final bool liked;

  Duration get duration => Duration(milliseconds: durationMs);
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
  /// Devuelve el total de me gusta que informa el servidor.
  Future<int> like(String postId);
  Future<int> unlike(String postId);
  Future<ReplyPage> replies(String postId, {String? cursor});
  Future<Reply> createReply(String postId, String assetId);
  Future<void> deleteReply(String replyId);

  /// Me gusta en una respuesta; devuelve el total del servidor.
  Future<int> likeReply(String replyId);
  Future<int> unlikeReply(String replyId);

  /// Hilo de una respuesta (cronológico).
  Future<ReplyPage> thread(String replyId, {String? cursor});

  /// Responde a una respuesta (cuelga de la principal del hilo).
  Future<Reply> createThreadReply(String replyId, String assetId);

  /// URL firmada de corta vida para oír una respuesta.
  Future<String> replyUrl(String replyId);
}

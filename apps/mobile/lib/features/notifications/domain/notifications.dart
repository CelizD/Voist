enum NotificationKind {
  follow,
  followRequest,
  followAccepted,
  like,
  reply,
  replyLike,
  mention,
  echo,
  unknown;

  static NotificationKind parse(String? s) => switch (s) {
        'FOLLOW' => follow,
        'FOLLOW_REQUEST' => followRequest,
        'FOLLOW_ACCEPTED' => followAccepted,
        'LIKE' => like,
        'REPLY' => reply,
        'REPLY_LIKE' => replyLike,
        'MENTION' => mention,
        'ECHO' => echo,
        _ => unknown,
      };
}

class AppNotification {
  const AppNotification({
    required this.id,
    required this.kind,
    required this.actorUsername,
    required this.actorName,
    required this.createdAt,
    required this.read,
    this.postId,
    this.postTitle,
    this.replyId,
  });

  factory AppNotification.fromJson(Map<String, dynamic> j) {
    final a = (j['actor'] as Map).cast<String, dynamic>();
    return AppNotification(
      id: j['id'] as String,
      kind: NotificationKind.parse(j['type'] as String?),
      actorUsername: a['username'] as String,
      actorName: a['displayName'] as String?,
      postId: j['postId'] as String?,
      postTitle: j['postTitle'] as String?,
      replyId: j['replyId'] as String?,
      createdAt: DateTime.tryParse(j['createdAt'] as String? ?? '') ??
          DateTime.fromMillisecondsSinceEpoch(0),
      read: j['read'] as bool? ?? false,
    );
  }

  final String id;
  final NotificationKind kind;
  final String actorUsername;
  final String? actorName;
  final String? postId;
  final String? postTitle;
  final String? replyId;
  final DateTime createdAt;
  final bool read;

  String get actor =>
      (actorName?.trim().isNotEmpty ?? false) ? actorName! : actorUsername;

  /// Frase del aviso, p. ej. «Bob le dio me gusta a «Mi historia»».
  String get text {
    final t = (postTitle?.isNotEmpty ?? false) ? ' «$postTitle»' : ' tu audio';
    return switch (kind) {
      NotificationKind.follow => '$actor empezó a seguirte',
      NotificationKind.followRequest => '$actor quiere seguirte',
      NotificationKind.followAccepted => '$actor aceptó tu solicitud',
      NotificationKind.like => 'A $actor le gustó$t',
      NotificationKind.reply => '$actor respondió a$t',
      NotificationKind.replyLike => 'A $actor le gustó tu respuesta',
      NotificationKind.mention => '$actor te mencionó en$t',
      NotificationKind.echo => '$actor compartió$t con una reflexión',
      NotificationKind.unknown => '$actor tiene novedades',
    };
  }

  /// Respuestas y me gusta en respuestas llevan directo a la respuesta (con su hilo).
  bool get opensReply =>
      (kind == NotificationKind.reply || kind == NotificationKind.replyLike) &&
      replyId != null;

  /// Los de tipo seguidor llevan al perfil; me gusta y respuestas, a la publicación.
  bool get opensPost =>
      (kind == NotificationKind.like ||
          kind == NotificationKind.reply ||
          kind == NotificationKind.replyLike ||
          kind == NotificationKind.mention ||
          kind == NotificationKind.echo) &&
      postId != null;
}

class NotificationPage {
  const NotificationPage(this.items, this.nextCursor);

  factory NotificationPage.fromJson(Map<String, dynamic> j) =>
      NotificationPage([
        for (final i in (j['items'] as List))
          AppNotification.fromJson((i as Map).cast<String, dynamic>())
      ], j['nextCursor'] as String?);

  final List<AppNotification> items;
  final String? nextCursor;
}

/// Preferencias de avisos. `quietStart/quietEnd`: minutos desde medianoche (hora local); ambos o ninguno.
class NotificationPrefs {
  const NotificationPrefs({
    this.follows = true,
    this.likes = true,
    this.replies = true,
    this.mentions = true,
    this.messages = true,
    this.push = true,
    this.quietStart,
    this.quietEnd,
  });

  factory NotificationPrefs.fromJson(Map<String, dynamic> j) =>
      NotificationPrefs(
        follows: j['follows'] as bool? ?? true,
        likes: j['likes'] as bool? ?? true,
        replies: j['replies'] as bool? ?? true,
        mentions: j['mentions'] as bool? ?? true,
        messages: j['messages'] as bool? ?? true,
        push: j['push'] as bool? ?? true,
        quietStart: (j['quietStart'] as num?)?.toInt(),
        quietEnd: (j['quietEnd'] as num?)?.toInt(),
      );

  final bool follows, likes, replies, mentions, messages, push;
  final int? quietStart;
  final int? quietEnd;

  bool get hasQuietHours => quietStart != null && quietEnd != null;

  NotificationPrefs copyWith({
    bool? follows,
    bool? likes,
    bool? replies,
    bool? mentions,
    bool? messages,
    bool? push,
    int? quietStart,
    int? quietEnd,
    bool clearQuiet = false,
  }) =>
      NotificationPrefs(
        follows: follows ?? this.follows,
        likes: likes ?? this.likes,
        replies: replies ?? this.replies,
        mentions: mentions ?? this.mentions,
        messages: messages ?? this.messages,
        push: push ?? this.push,
        quietStart: clearQuiet ? null : (quietStart ?? this.quietStart),
        quietEnd: clearQuiet ? null : (quietEnd ?? this.quietEnd),
      );
}

String formatMinutes(int m) =>
    '${(m ~/ 60).toString().padLeft(2, '0')}:${(m % 60).toString().padLeft(2, '0')}';

abstract class NotificationsRepository {
  Future<NotificationPrefs> preferences();

  /// Guarda solo lo que se pasa. `quiet*` null con [clearQuiet] quita el horario de silencio.
  /// [utcOffsetMin] es la diferencia de la hora local con UTC (el servidor la usa para el silencio).
  Future<NotificationPrefs> savePreferences(
    NotificationPrefs prefs, {
    required int utcOffsetMin,
  });

  Future<NotificationPage> page({String? cursor});
  Future<int> unreadCount();

  /// Sin ids marca todas como leídas.
  Future<void> markRead({List<String>? ids});
  Future<void> registerDevice(String token, String platform);
  Future<void> removeDevice(String token);
}

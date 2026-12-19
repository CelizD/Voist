enum NotificationKind {
  follow,
  followRequest,
  followAccepted,
  like,
  reply,
  replyLike,
  mention,
  echo,
  security,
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
        'SECURITY' => security,
        _ => unknown,
      };
}

class AppNotification {
  const AppNotification({
    required this.id,
    required this.kind,
    required this.actorUsername,
    required this.actorName,
    this.count = 1,
    this.link,
    this.code,
    required this.createdAt,
    required this.read,
    this.postId,
    this.postTitle,
    this.replyId,
  });

  factory AppNotification.fromJson(Map<String, dynamic> j) {
    // Las alertas de seguridad no tienen actor.
    final a = (j['actor'] as Map?)?.cast<String, dynamic>();
    return AppNotification(
      id: j['id'] as String,
      kind: NotificationKind.parse(j['type'] as String?),
      actorUsername: a?['username'] as String?,
      actorName: a?['displayName'] as String?,
      count: (j['count'] as num?)?.toInt() ?? 1,
      link: j['link'] as String?,
      code: j['code'] as String?,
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
  final String? actorUsername;
  final String? actorName;

  /// Cuántos avisos parecidos agrupa (me gusta en lo mismo, nuevos seguidores).
  final int count;

  /// Ruta de la app a la que lleva (ver `DeepLinks`) y, en alertas de seguridad, de cuál se trata.
  final String? link;
  final String? code;
  final String? postId;
  final String? postTitle;
  final String? replyId;
  final DateTime createdAt;
  final bool read;

  String get actor => (actorName?.trim().isNotEmpty ?? false)
      ? actorName!
      : (actorUsername ?? 'Alguien');

  /// «Ana» o «Ana y 2 más».
  String get actors => count > 1 ? '$actor y ${count - 1} más' : actor;

  /// Frase del aviso, p. ej. «Bob le dio me gusta a «Mi historia»».
  String get text {
    final t = (postTitle?.isNotEmpty ?? false) ? ' «$postTitle»' : ' tu audio';
    final many = count > 1;
    return switch (kind) {
      NotificationKind.follow =>
        many ? '$actors empezaron a seguirte' : '$actor empezó a seguirte',
      NotificationKind.followRequest => '$actor quiere seguirte',
      NotificationKind.followAccepted => '$actor aceptó tu solicitud',
      NotificationKind.like =>
        many ? 'A $actors les gustó$t' : 'A $actor le gustó$t',
      NotificationKind.reply => '$actor respondió a$t',
      NotificationKind.replyLike => many
          ? 'A $actors les gustó tu respuesta'
          : 'A $actor le gustó tu respuesta',
      NotificationKind.mention => '$actor te mencionó en$t',
      NotificationKind.echo => '$actor compartió$t con una reflexión',
      NotificationKind.security => switch (code) {
          'NEW_LOGIN' =>
            'Iniciaron sesión en un dispositivo nuevo. Si no fuiste tú, cambia tu contraseña.',
          'PASSWORD_RESET' => 'Se cambió la contraseña de tu cuenta.',
          'SESSIONS_REVOKED' =>
            'Cerramos tus sesiones por actividad sospechosa. Vuelve a iniciar sesión.',
          'SANCTION_WARNING' =>
            'Recibiste una advertencia por incumplir las normas. Puedes apelarla.',
          'CONTENT_REMOVED' =>
            'Retiramos una de tus publicaciones por incumplir las normas. Puedes apelar.',
          'CONTENT_HIDDEN' =>
            'Ocultamos una de tus publicaciones mientras la revisamos.',
          'CONTENT_RESTORED' =>
            'Revisamos tu publicación y volvió a estar visible.',
          'APPEAL_UPHELD' => 'Revisamos tu apelación y mantenemos la decisión.',
          'APPEAL_OVERTURNED' =>
            'Revisamos tu apelación y revocamos la sanción.',
          _ => 'Alerta de seguridad en tu cuenta',
        },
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

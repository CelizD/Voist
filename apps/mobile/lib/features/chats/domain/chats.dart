class ChatPartner {
  const ChatPartner(
      {required this.id, required this.username, this.displayName});

  factory ChatPartner.fromJson(Map<String, dynamic> j) => ChatPartner(
        id: j['id'] as String,
        username: j['username'] as String,
        displayName: j['displayName'] as String?,
      );

  final String id;
  final String username;
  final String? displayName;

  String get name =>
      (displayName?.trim().isNotEmpty ?? false) ? displayName! : username;
}

class ConversationSummary {
  const ConversationSummary({
    required this.id,
    required this.partner,
    required this.unread,
    this.state = 'ACTIVE',
    this.muted = false,
    this.archived = false,
    this.lastMine,
    this.lastDurationMs,
    this.lastAt,
  });

  factory ConversationSummary.fromJson(Map<String, dynamic> j) {
    final last = j['lastMessage'] as Map<String, dynamic>?;
    return ConversationSummary(
      id: j['id'] as String,
      partner: ChatPartner.fromJson((j['with'] as Map).cast<String, dynamic>()),
      unread: (j['unread'] as num?)?.toInt() ?? 0,
      state: j['state'] as String? ?? 'ACTIVE',
      muted: j['muted'] as bool? ?? false,
      archived: j['archived'] as bool? ?? false,
      lastMine: last?['mine'] as bool?,
      lastDurationMs: (last?['durationMs'] as num?)?.toInt(),
      lastAt: DateTime.tryParse(j['lastMessageAt'] as String? ?? ''),
    );
  }

  final String id;
  final ChatPartner partner;
  final int unread;

  /// `ACTIVE`, `REQUEST_SENT`, `REQUEST_RECEIVED` o `REQUEST_DECLINED`.
  final String state;

  /// Silenciada (sin avisos ni insignia) y archivada (fuera de la bandeja): decisiones solo mías.
  final bool muted;
  final bool archived;
  final bool? lastMine;
  final int? lastDurationMs;
  final DateTime? lastAt;

  /// «Tú: mensaje de voz · 0:12» o «Mensaje de voz · 0:12».
  String get preview {
    if (lastDurationMs == null) return 'Sin mensajes';
    final s = lastDurationMs! ~/ 1000;
    final t = '${s ~/ 60}:${(s % 60).toString().padLeft(2, '0')}';
    return '${lastMine == true ? 'Tú: ' : ''}Mensaje de voz · $t';
  }
}

class ConversationPage {
  const ConversationPage(this.items, this.nextCursor);

  factory ConversationPage.fromJson(Map<String, dynamic> j) =>
      ConversationPage([
        for (final i in (j['items'] as List))
          ConversationSummary.fromJson((i as Map).cast<String, dynamic>())
      ], j['nextCursor'] as String?);

  final List<ConversationSummary> items;
  final String? nextCursor;
}

/// Tarjeta del mensaje al que se responde (F09.09); `unavailable` si ya se borró.
class ReplyRef {
  const ReplyRef(
      {required this.id,
      this.mine = false,
      this.durationMs = 0,
      this.unavailable = false});

  factory ReplyRef.fromJson(Map<String, dynamic> j) => ReplyRef(
        id: j['id'] as String,
        mine: j['mine'] as bool? ?? false,
        durationMs: (j['durationMs'] as num?)?.toInt() ?? 0,
        unavailable: j['unavailable'] as bool? ?? false,
      );

  final String id;
  final bool mine;
  final int durationMs;
  final bool unavailable;
}

class ChatMessage {
  const ChatMessage({
    required this.id,
    required this.mine,
    required this.durationMs,
    required this.waveform,
    required this.createdAt,
    this.status = 'SENT',
    this.listened = false,
    this.replyTo,
  });

  factory ChatMessage.fromJson(Map<String, dynamic> j) => ChatMessage(
        id: j['id'] as String,
        mine: j['mine'] as bool? ?? false,
        durationMs: (j['durationMs'] as num?)?.toInt() ?? 0,
        waveform: ((j['waveform'] as List?) ?? const [])
            .map((e) => (e as num).toInt())
            .toList(),
        createdAt: DateTime.tryParse(j['createdAt'] as String? ?? '') ??
            DateTime.fromMillisecondsSinceEpoch(0),
        status: j['status'] as String? ?? 'SENT',
        listened: j['listened'] as bool? ?? false,
        replyTo: j['replyTo'] == null
            ? null
            : ReplyRef.fromJson((j['replyTo'] as Map).cast<String, dynamic>()),
      );

  final String id;
  final bool mine;

  /// De mis mensajes: `SENT`, `DELIVERED` o `LISTENED`.
  final String status;

  /// De los que recibo: si ya los oí.
  final bool listened;

  /// Mensaje al que responde, si lo hace.
  final ReplyRef? replyTo;
  final int durationMs;
  final List<int> waveform;
  final DateTime createdAt;

  Duration get duration => Duration(milliseconds: durationMs);
}

/// Mensajes en orden cronológico (el servidor los entrega del más nuevo al más antiguo).
class MessagePage {
  const MessagePage(this.items, this.nextCursor, {this.state = 'ACTIVE'});

  factory MessagePage.fromJson(Map<String, dynamic> j) => MessagePage(
        [
          for (final i in (j['items'] as List).reversed)
            ChatMessage.fromJson((i as Map).cast<String, dynamic>())
        ],
        j['nextCursor'] as String?,
        state: j['state'] as String? ?? 'ACTIVE',
      );

  /// Estado de la conversación para quien la mira (ver [ConversationSummary.state]).
  final String state;

  /// Más antiguos al principio.
  final List<ChatMessage> items;

  /// Cursor para pedir los anteriores.
  final String? nextCursor;
}

abstract class ChatsRepository {
  Future<ConversationPage> conversations(
      {String? cursor, bool archived = false});

  /// Silenciar y/o archivar una conversación (solo para mí).
  Future<void> setSettings(String conversationId,
      {bool? muted, bool? archived});

  /// Solicitudes de mensaje recibidas y aún sin responder.
  Future<ConversationPage> requests({String? cursor});
  Future<void> accept(String conversationId);
  Future<void> decline(String conversationId);

  /// Lo que pide atención en la pestaña: mensajes sin oír + solicitudes pendientes.
  Future<int> unreadCount();

  /// Abre (o recupera) la conversación con esta persona.
  Future<ConversationSummary> open(String username);
  Future<MessagePage> messages(String conversationId, {String? cursor});

  /// [clientId] hace seguro el reintento (el servidor no duplica); [replyToId] responde a un mensaje concreto.
  Future<ChatMessage> send(String conversationId, String assetId,
      {String? clientId, String? replyToId});
  Future<void> markRead(String conversationId);
  Future<void> delete(String messageId);
  Future<String> playUrl(String messageId);
}

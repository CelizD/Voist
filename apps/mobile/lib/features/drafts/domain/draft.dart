/// Tramo elegido al recortar. El recorte se aplica en el servidor al procesar; el archivo local no se toca.
class TrimRange {
  const TrimRange(this.start, this.end);

  final Duration start;
  final Duration end;

  Duration get length => end - start;

  @override
  bool operator ==(Object other) =>
      other is TrimRange && other.start == start && other.end == end;

  @override
  int get hashCode => Object.hash(start, end);
}

/// Un borrador: el audio grabado (copiado a la carpeta de la app) y lo escrito en el formulario.
class Draft {
  const Draft({
    required this.id,
    required this.audioPath,
    required this.duration,
    required this.updatedAt,
    this.trim,
    this.title = '',
    this.description = '',
    this.category,
    this.audience = 'PUBLIC',
    this.oneListen = false,
    this.replyPolicy = 'EVERYONE',
  });

  factory Draft.fromJson(Map<String, dynamic> j, String audioPath) => Draft(
        id: j['id'] as String,
        audioPath: audioPath,
        duration: Duration(milliseconds: j['durationMs'] as int),
        updatedAt: DateTime.parse(j['updatedAt'] as String),
        trim: j['trimStartMs'] == null
            ? null
            : TrimRange(Duration(milliseconds: j['trimStartMs'] as int),
                Duration(milliseconds: j['trimEndMs'] as int)),
        title: j['title'] as String? ?? '',
        description: j['description'] as String? ?? '',
        category: j['category'] as String?,
        audience: j['audience'] as String? ?? 'PUBLIC',
        oneListen: j['oneListen'] as bool? ?? false,
        replyPolicy: j['replyPolicy'] as String? ?? 'EVERYONE',
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'durationMs': duration.inMilliseconds,
        'updatedAt': updatedAt.toIso8601String(),
        if (trim != null) 'trimStartMs': trim!.start.inMilliseconds,
        if (trim != null) 'trimEndMs': trim!.end.inMilliseconds,
        'title': title,
        'description': description,
        'category': category,
        'audience': audience,
        'oneListen': oneListen,
        'replyPolicy': replyPolicy,
      };

  final String id;
  final String audioPath;
  final Duration duration;
  final DateTime updatedAt;
  final TrimRange? trim;
  final String title;
  final String description;
  final String? category;
  final String audience;
  final bool oneListen;
  final String replyPolicy;

  /// Duración que tendrá lo publicado.
  Duration get effectiveDuration => trim?.length ?? duration;
}

abstract class DraftStore {
  /// Del más reciente al más antiguo. Ignora los archivos dañados.
  Future<List<Draft>> list();

  /// Guarda (o actualiza) el borrador copiando el audio a la carpeta de borradores si aún no está allí.
  Future<Draft> save(Draft draft);
  Future<void> delete(String id);
}

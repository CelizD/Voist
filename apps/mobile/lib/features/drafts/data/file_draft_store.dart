import 'dart:convert';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';

import '../domain/draft.dart';

/// Borradores en la carpeta de documentos de la app: `<id>.json` + `<id>.m4a`.
///
/// Se eligió un archivo JSON por borrador en lugar de Drift/SQLite: son pocos registros, no hay
/// consultas ni relaciones y así no se añade generación de código ni dependencias nativas.
class FileDraftStore implements DraftStore {
  FileDraftStore(this._dir);

  final Future<Directory> Function() _dir;

  Future<Directory> _ensure() async {
    final d = await _dir();
    if (!await d.exists()) await d.create(recursive: true);
    return d;
  }

  @override
  Future<List<Draft>> list() async {
    final d = await _ensure();
    final out = <Draft>[];
    await for (final f in d.list()) {
      if (f is! File || !f.path.endsWith('.json')) continue;
      try {
        final id = f.uri.pathSegments.last.replaceAll('.json', '');
        final audio = File('${d.path}/$id.m4a');
        // Sin audio no hay borrador que recuperar.
        if (!await audio.exists()) continue;
        out.add(Draft.fromJson(
            jsonDecode(await f.readAsString()) as Map<String, dynamic>,
            audio.path));
      } catch (_) {
        continue; // JSON dañado: se omite sin romper la lista
      }
    }
    out.sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
    return out;
  }

  @override
  Future<Draft> save(Draft draft) async {
    final d = await _ensure();
    final target = File('${d.path}/${draft.id}.m4a');
    if (draft.audioPath != target.path) {
      await File(draft.audioPath).copy(target.path);
    }
    final saved = Draft(
      id: draft.id,
      audioPath: target.path,
      duration: draft.duration,
      updatedAt: DateTime.now(),
      trim: draft.trim,
      title: draft.title,
      description: draft.description,
      category: draft.category,
      audience: draft.audience,
      oneListen: draft.oneListen,
      replyPolicy: draft.replyPolicy,
    );
    // Se escribe a un temporal y se renombra: un corte a mitad no deja un JSON a medias.
    final tmp = File('${d.path}/${draft.id}.json.tmp');
    await tmp.writeAsString(jsonEncode(saved.toJson()), flush: true);
    await tmp.rename('${d.path}/${draft.id}.json');
    return saved;
  }

  @override
  Future<void> delete(String id) async {
    final d = await _ensure();
    for (final ext in ['json', 'm4a', 'json.tmp']) {
      final f = File('${d.path}/$id.$ext');
      if (await f.exists()) await f.delete();
    }
  }
}

final draftStoreProvider =
    Provider<DraftStore>((ref) => FileDraftStore(() async {
          final docs = await getApplicationDocumentsDirectory();
          return Directory('${docs.path}/drafts');
        }));

final draftsProvider = FutureProvider.autoDispose<List<Draft>>(
    (ref) => ref.watch(draftStoreProvider).list());

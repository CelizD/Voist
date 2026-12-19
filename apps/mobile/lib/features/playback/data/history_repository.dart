import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../../core/providers/providers.dart';
import '../../posts/domain/post.dart';

/// Una entrada del historial propio (`GET /playback/history`).
class HistoryItem {
  const HistoryItem({
    required this.post,
    required this.plays,
    required this.positionMs,
    required this.completed,
    required this.lastPlayedAt,
  });

  factory HistoryItem.fromJson(Map<String, dynamic> j) {
    final p = (j['post'] as Map).cast<String, dynamic>();
    final author = (p['author'] as Map).cast<String, dynamic>();
    return HistoryItem(
      post: Post(
        id: p['id'] as String,
        authorUsername: author['username'] as String,
        authorName: author['displayName'] as String?,
        title: p['title'] as String?,
        description: null,
        category: null,
        hashtags: const [],
        audience: 'PUBLIC',
        listenMode: p['listenMode'] as String? ?? 'UNLIMITED',
        durationMs: (p['durationMs'] as num?)?.toInt() ?? 0,
        waveform: const [],
        pinned: false,
        plays: 0,
        likes: 0,
        replies: 0,
        listened: true,
        locked: j['locked'] as bool? ?? false,
      ),
      plays: (j['plays'] as num?)?.toInt() ?? 1,
      positionMs: (j['positionMs'] as num?)?.toInt() ?? 0,
      completed: j['completed'] as bool? ?? false,
      lastPlayedAt: DateTime.tryParse(j['lastPlayedAt'] as String? ?? '') ??
          DateTime.fromMillisecondsSinceEpoch(0),
    );
  }

  final Post post;
  final int plays;
  final int positionMs;
  final bool completed;
  final DateTime lastPlayedAt;

  /// Lo que se muestra del avance: completo, bloqueado (OneListen) o dónde se quedó.
  String get statusLabel {
    if (post.locked) return 'OneListen · ya escuchado';
    if (completed) return 'Escuchado completo';
    if (positionMs > 0) {
      return 'Te quedaste en ${formatDuration(Duration(milliseconds: positionMs))}';
    }
    return 'Empezado';
  }
}

abstract class HistoryRepository {
  Future<List<HistoryItem>> history();
}

class HistoryRepositoryImpl implements HistoryRepository {
  HistoryRepositoryImpl(this._dio);

  final Dio _dio;

  @override
  Future<List<HistoryItem>> history() async {
    try {
      final res = await _dio.get<Map<String, dynamic>>('/playback/history',
          queryParameters: {'limit': 50});
      return [
        for (final i in (res.data!['items'] as List))
          HistoryItem.fromJson((i as Map).cast<String, dynamic>())
      ];
    } catch (e) {
      throw toApiException(e);
    }
  }
}

final historyRepositoryProvider = Provider<HistoryRepository>(
    (ref) => HistoryRepositoryImpl(ref.watch(dioProvider)));

final historyProvider = FutureProvider.autoDispose<List<HistoryItem>>(
    (ref) => ref.watch(historyRepositoryProvider).history());

/// «hace 5 min», «hace 3 h», «hace 2 d» o la fecha.
String timeAgo(DateTime t, {DateTime? now}) {
  final d = (now ?? DateTime.now()).difference(t);
  if (d.inMinutes < 1) return 'ahora';
  if (d.inMinutes < 60) return 'hace ${d.inMinutes} min';
  if (d.inHours < 24) return 'hace ${d.inHours} h';
  if (d.inDays < 30) return 'hace ${d.inDays} d';
  return '${t.day.toString().padLeft(2, '0')}/${t.month.toString().padLeft(2, '0')}/${t.year}';
}

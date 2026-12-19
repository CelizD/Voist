import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../../core/providers/providers.dart';

class UploadResult {
  const UploadResult(this.assetId, this.durationMs, this.waveform);

  final String assetId;
  final int durationMs;
  final List<int> waveform;
}

final uploadServiceProvider = Provider<UploadService>(
  (ref) => UploadService(ref.watch(dioProvider), ref.watch(plainDioProvider)),
);

/// Flujo de subida: URL firmada → PUT directo al almacenamiento (con progreso) → `complete`
/// → sondeo hasta que el worker termina de procesar el audio.
class UploadService {
  UploadService(
    this._api,
    this._storage, {
    this.pollInterval = const Duration(seconds: 1),
    this.processingTimeout = const Duration(seconds: 90),
  });

  final Dio _api;
  final Dio _storage;
  final Duration pollInterval;
  final Duration processingTimeout;

  Future<UploadResult> upload(
    File file, {
    String purpose = 'POST',
    String contentType = 'audio/mp4',
    Duration? trimStart,
    Duration? trimEnd,
    void Function(double progress)? onProgress,
    void Function()? onProcessing,
  }) async {
    try {
      final bytes = await file.readAsBytes();
      final created =
          await _api.post<Map<String, dynamic>>('/audio/uploads', data: {
        'purpose': purpose,
        'contentType': contentType,
        'sizeBytes': bytes.length,
        // El recorte lo aplica el servidor al procesar; el original no se conserva.
        if (trimStart != null && trimEnd != null) ...{
          'trimStartMs': trimStart.inMilliseconds,
          'trimEndMs': trimEnd.inMilliseconds,
        },
      });
      final id = created.data!['id'] as String;
      final headers = (created.data!['headers'] as Map).cast<String, dynamic>();

      // El tamaño exacto va firmado en la URL: se envía el mismo número de bytes.
      await _storage.put<void>(
        created.data!['uploadUrl'] as String,
        data: Stream<List<int>>.value(Uint8List.fromList(bytes)),
        options: Options(
            headers: {...headers, Headers.contentLengthHeader: bytes.length}),
        onSendProgress: (sent, total) {
          if (total > 0) onProgress?.call(sent / total);
        },
      );
      onProgress?.call(1);

      await _api.post<void>('/audio/uploads/$id/complete');
      onProcessing?.call();
      return await _waitReady(id);
    } catch (e) {
      throw toApiException(e);
    }
  }

  Future<UploadResult> _waitReady(String id) async {
    final deadline = DateTime.now().add(processingTimeout);
    while (true) {
      final res = await _api.get<Map<String, dynamic>>('/audio/$id');
      final d = res.data!;
      switch (d['status']) {
        case 'READY':
          return UploadResult(
            id,
            d['durationMs'] as int? ?? 0,
            ((d['waveform'] as List?) ?? const [])
                .map((e) => (e as num).toInt())
                .toList(),
          );
        case 'FAILED':
          throw ApiException(
              (d['error'] as String?) ?? 'No se pudo procesar el audio');
      }
      if (DateTime.now().isAfter(deadline)) {
        throw const ApiException(
            'El audio tarda demasiado en procesarse. Inténtalo de nuevo.');
      }
      await Future<void>.delayed(pollInterval);
    }
  }
}

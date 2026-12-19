import 'dart:async';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/network/api_client.dart';
import '../../../shared/waveform_view.dart';
import '../../posts/data/upload_service.dart';
import '../../posts/domain/post.dart';
import '../../recorder/data/recorder_service.dart';
import '../../recorder/presentation/recorder_controller.dart';
import '../data/profile_repository_impl.dart';
import 'profile_providers.dart';

/// Graba, escucha y guarda la bio de voz (máx. 30 s).
class VoiceBioScreen extends ConsumerStatefulWidget {
  const VoiceBioScreen({super.key, required this.username});

  final String username;

  @override
  ConsumerState<VoiceBioScreen> createState() => _VoiceBioScreenState();
}

class _VoiceBioScreenState extends ConsumerState<VoiceBioScreen> {
  late final RecorderController _rec =
      ref.read(voiceBioRecorderProvider.notifier);
  PreviewPlayer? _player;
  StreamSubscription<bool>? _playingSub;
  StreamSubscription<Duration>? _posSub;
  bool _playing = false;
  double _progress = 0;
  String? _loadedPath;

  bool _saving = false;
  String? _stage;
  double _uploadProgress = 0;
  String? _error;

  /// Si la subida ya terminó pero fijar la bio falló, el reintento no vuelve a subir.
  String? _assetId;

  @override
  void initState() {
    super.initState();
    // Empieza limpia aunque se haya dejado una grabación a medias.
    Future.microtask(_rec.discard);
  }

  @override
  void dispose() {
    _playingSub?.cancel();
    _posSub?.cancel();
    _player?.dispose();
    Future.microtask(_rec.discard);
    super.dispose();
  }

  void _prepare(String path, Duration total) {
    if (_loadedPath == path) return;
    _loadedPath = path;
    _playingSub?.cancel();
    _posSub?.cancel();
    _player?.dispose();
    final p = _player = ref.read(previewPlayerFactoryProvider)();
    _playingSub = p.playing.listen((v) {
      if (mounted) setState(() => _playing = v);
    });
    _posSub = p.position.listen((pos) {
      if (mounted && total.inMilliseconds > 0) {
        setState(() => _progress =
            (pos.inMilliseconds / total.inMilliseconds).clamp(0.0, 1.0));
      }
    });
    p.load(path).catchError((Object _) {
      if (mounted) setState(() => _error = 'No se pudo cargar la vista previa');
    });
  }

  Future<void> _save(String path) async {
    setState(() {
      _saving = true;
      _error = null;
      _uploadProgress = 0;
      _stage = 'Subiendo…';
    });
    try {
      _assetId ??= (await ref.read(uploadServiceProvider).upload(
        File(path),
        purpose: 'VOICE_BIO',
        onProgress: (p) {
          if (mounted) setState(() => _uploadProgress = p);
        },
        onProcessing: () {
          if (mounted) setState(() => _stage = 'Procesando…');
        },
      ))
          .assetId;
      await ref.read(profileRepositoryProvider).setVoiceBio(_assetId);
      ref.invalidate(profileProvider(widget.username));
      if (mounted) context.pop();
    } catch (e) {
      if (mounted) {
        setState(() {
          _saving = false;
          _error = toApiException(e).message;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(voiceBioRecorderProvider);
    final theme = Theme.of(context);
    final recording = s.status == RecorderStatus.recording;
    final recorded = s.status == RecorderStatus.recorded && s.path != null;
    if (recorded) _prepare(s.path!, s.elapsed);

    return Scaffold(
      appBar: AppBar(title: const Text('Bio de voz')),
      body: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          children: [
            Text('Preséntate con tu voz en hasta 30 segundos.',
                style: theme.textTheme.bodyMedium),
            const Spacer(),
            Text(formatDuration(s.elapsed),
                key: const Key('bio-timer'),
                style: theme.textTheme.displayMedium),
            const SizedBox(height: 16),
            if (recording && s.levels.isNotEmpty)
              WaveformView(values: s.levels, maxValue: 1, height: 72),
            const SizedBox(height: 8),
            Text(
              switch (s.status) {
                RecorderStatus.recording => 'Grabando…',
                RecorderStatus.recorded => 'Listo para escuchar',
                _ => 'Toca para grabar (máx. 30 s)',
              },
              key: const Key('bio-status'),
            ),
            if (s.error != null || _error != null) ...[
              const SizedBox(height: 12),
              Text(_error ?? s.error!,
                  key: const Key('bio-error'),
                  style: TextStyle(color: theme.colorScheme.error)),
            ],
            const Spacer(),
            if (recorded) ...[
              Row(
                children: [
                  IconButton.filled(
                    key: const Key('bio-preview-play'),
                    onPressed: _saving
                        ? null
                        : (_playing ? _player?.pause : _player?.play),
                    icon: Icon(_playing ? Icons.pause : Icons.play_arrow),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                      child: LinearProgressIndicator(
                          value: _progress, minHeight: 6)),
                ],
              ),
              const SizedBox(height: 16),
              if (_saving) ...[
                LinearProgressIndicator(
                    value: _stage == 'Subiendo…' ? _uploadProgress : null),
                const SizedBox(height: 8),
                Text(_stage ?? '', key: const Key('bio-stage')),
              ] else
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton(
                        key: const Key('bio-redo'),
                        onPressed: () {
                          _assetId = null;
                          _loadedPath = null;
                          _rec.discard();
                        },
                        child: const Text('Repetir'),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: FilledButton(
                        key: const Key('bio-save'),
                        onPressed: () => _save(s.path!),
                        child: const Text('Guardar'),
                      ),
                    ),
                  ],
                ),
            ] else
              IconButton.filled(
                key: const Key('bio-rec-main'),
                iconSize: 48,
                tooltip: recording ? 'Terminar' : 'Grabar',
                onPressed: recording ? _rec.stop : _rec.start,
                icon: Icon(recording ? Icons.stop : Icons.mic),
              ),
            const SizedBox(height: 24),
          ],
        ),
      ),
    );
  }
}

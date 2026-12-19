import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../shared/waveform_view.dart';
import '../../drafts/domain/draft.dart';
import '../../drafts/presentation/trim_sheet.dart';
import '../../posts/domain/post.dart';
import '../../posts/presentation/publish_screen.dart';
import '../data/recorder_service.dart';
import 'recorder_controller.dart';

class RecorderScreen extends ConsumerWidget {
  const RecorderScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(recorderControllerProvider);
    final c = ref.read(recorderControllerProvider.notifier);
    final theme = Theme.of(context);
    final active = s.status == RecorderStatus.recording ||
        s.status == RecorderStatus.paused;

    return Scaffold(
      appBar: AppBar(
        title: const Text('Nueva publicación'),
        actions: [
          IconButton(
            key: const Key('open-drafts'),
            tooltip: 'Borradores',
            icon: const Icon(Icons.folder_open),
            onPressed: () => context.push('/drafts'),
          ),
        ],
      ),
      body: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          children: [
            Text('Graba tu voz y compártela.',
                style: theme.textTheme.bodyMedium),
            const Spacer(),
            Text(
              formatDuration(s.elapsed),
              key: const Key('rec-timer'),
              style: theme.textTheme.displayMedium?.copyWith(
                  fontFeatures: const [FontFeature.tabularFigures()]),
            ),
            const SizedBox(height: 16),
            if (s.levels.isNotEmpty)
              WaveformView(values: s.levels, maxValue: 1, height: 72),
            const SizedBox(height: 8),
            Text(
              switch (s.status) {
                RecorderStatus.recording => 'Grabando…',
                RecorderStatus.paused => 'En pausa',
                RecorderStatus.recorded => 'Listo para escuchar',
                _ => 'Toca para grabar (máx. 5 min)',
              },
              key: const Key('rec-status'),
            ),
            if (s.error != null) ...[
              const SizedBox(height: 12),
              Text(s.error!,
                  key: const Key('rec-error'),
                  style: TextStyle(color: theme.colorScheme.error)),
            ],
            const Spacer(),
            if (s.status == RecorderStatus.recorded && s.path != null)
              _PreviewCard(path: s.path!, duration: s.elapsed)
            else
              Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  if (active)
                    IconButton.filledTonal(
                      key: const Key('rec-pause'),
                      iconSize: 32,
                      tooltip: s.status == RecorderStatus.paused
                          ? 'Reanudar'
                          : 'Pausar',
                      onPressed: s.status == RecorderStatus.paused
                          ? c.resume
                          : c.pause,
                      icon: Icon(s.status == RecorderStatus.paused
                          ? Icons.mic
                          : Icons.pause),
                    ),
                  const SizedBox(width: 24),
                  IconButton.filled(
                    key: const Key('rec-main'),
                    iconSize: 48,
                    tooltip: active ? 'Terminar' : 'Grabar',
                    onPressed: active ? c.stop : c.start,
                    icon: Icon(active ? Icons.stop : Icons.mic),
                  ),
                  const SizedBox(width: 24),
                  if (active)
                    IconButton(
                      key: const Key('rec-discard'),
                      iconSize: 32,
                      tooltip: 'Descartar',
                      onPressed: c.discard,
                      icon: const Icon(Icons.delete_outline),
                    ),
                ],
              ),
            const SizedBox(height: 24),
          ],
        ),
      ),
    );
  }
}

class _PreviewCard extends ConsumerStatefulWidget {
  const _PreviewCard({required this.path, required this.duration});

  final String path;
  final Duration duration;

  @override
  ConsumerState<_PreviewCard> createState() => _PreviewCardState();
}

class _PreviewCardState extends ConsumerState<_PreviewCard> {
  late final PreviewPlayer _player;
  StreamSubscription<bool>? _playingSub;
  StreamSubscription<Duration>? _posSub;
  bool _playing = false;
  double _progress = 0;
  TrimRange? _trim;
  String? _loadError;

  @override
  void initState() {
    super.initState();
    _player = ref.read(previewPlayerFactoryProvider)();
    _playingSub = _player.playing.listen((p) {
      if (mounted) {
        setState(() => _playing = p);
      }
    });
    _posSub = _player.position.listen((p) {
      final total = widget.duration.inMilliseconds;
      if (mounted && total > 0) {
        setState(() => _progress = (p.inMilliseconds / total).clamp(0.0, 1.0));
      }
    });
    _player.load(widget.path).catchError((Object e) {
      if (mounted) {
        setState(() => _loadError = 'No se pudo cargar la vista previa');
      }
    });
  }

  @override
  void dispose() {
    _playingSub?.cancel();
    _posSub?.cancel();
    _player.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = ref.read(recorderControllerProvider.notifier);
    return Column(
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Row(
              children: [
                IconButton.filled(
                  key: const Key('preview-play'),
                  onPressed: _loadError != null
                      ? null
                      : (_playing ? _player.pause : _player.play),
                  icon: Icon(_playing ? Icons.pause : Icons.play_arrow),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child:
                      LinearProgressIndicator(value: _progress, minHeight: 6),
                ),
                const SizedBox(width: 12),
                Text(formatDuration(widget.duration)),
              ],
            ),
          ),
        ),
        if (_loadError != null) Text(_loadError!),
        const SizedBox(height: 8),
        Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            TextButton.icon(
              key: const Key('preview-trim'),
              icon: const Icon(Icons.content_cut),
              label: Text(_trim == null
                  ? 'Recortar'
                  : 'Recortado: ${formatDuration(_trim!.start)}–${formatDuration(_trim!.end)}'),
              onPressed: () async {
                final r = await showTrimSheet(context,
                    path: widget.path,
                    duration: widget.duration,
                    initial: _trim);
                if (r != null && mounted) {
                  setState(() => _trim = effectiveTrim(r, widget.duration));
                }
              },
            ),
            if (_trim != null)
              IconButton(
                key: const Key('preview-untrim'),
                tooltip: 'Quitar recorte',
                icon: const Icon(Icons.close),
                onPressed: () => setState(() => _trim = null),
              ),
          ],
        ),
        const SizedBox(height: 12),
        Row(
          children: [
            Expanded(
              child: OutlinedButton(
                key: const Key('preview-redo'),
                onPressed: c.discard,
                child: const Text('Repetir'),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: FilledButton(
                key: const Key('preview-continue'),
                onPressed: () => context.push(
                  '/publish',
                  extra: PublishArgs(
                      path: widget.path,
                      duration: widget.duration,
                      trim: _trim),
                ),
                child: const Text('Continuar'),
              ),
            ),
          ],
        ),
      ],
    );
  }
}

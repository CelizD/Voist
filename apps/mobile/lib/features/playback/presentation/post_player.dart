import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../shared/waveform_view.dart';
import '../../posts/domain/post.dart';
import 'player_controller.dart';

/// Reproductor compacto de una publicación: botón, onda con progreso, tiempo y velocidad.
class PostPlayer extends ConsumerWidget {
  const PostPlayer({super.key, required this.post});

  final Post post;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(playerControllerProvider(post));
    final ctrl = ref.read(playerControllerProvider(post).notifier);
    final theme = Theme.of(context);
    final total = post.duration.inMilliseconds;
    final progress =
        total == 0 ? 0.0 : (s.position.inMilliseconds / total).clamp(0.0, 1.0);
    final locked = s.status == PlayerStatus.locked;

    final icon = switch (s.status) {
      PlayerStatus.playing => Icons.pause_circle_filled,
      PlayerStatus.locked => Icons.lock,
      PlayerStatus.finished => Icons.replay_circle_filled,
      _ => Icons.play_circle_filled,
    };

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            s.status == PlayerStatus.loading
                ? const SizedBox(
                    width: 48,
                    height: 48,
                    child: Padding(
                        padding: EdgeInsets.all(12),
                        child: CircularProgressIndicator(strokeWidth: 2)),
                  )
                : IconButton(
                    key: const Key('player-toggle'),
                    iconSize: 40,
                    tooltip: switch (s.status) {
                      PlayerStatus.playing => 'Pausar',
                      PlayerStatus.locked => 'Ya escuchado',
                      _ => 'Reproducir',
                    },
                    onPressed: locked ? null : ctrl.toggle,
                    icon: Icon(icon),
                  ),
            Expanded(
                child: WaveformView(
                    values: post.waveform,
                    height: 40,
                    progress: locked ? 1 : progress)),
          ],
        ),
        Row(
          children: [
            const SizedBox(width: 12),
            Text(
                '${formatDuration(s.position)} / ${formatDuration(post.duration)}',
                style: theme.textTheme.bodySmall),
            const Spacer(),
            if (!post.oneListen) ...[
              IconButton(
                key: const Key('player-back'),
                tooltip: 'Retroceder 10 s',
                icon: const Icon(Icons.replay_10),
                onPressed: () => ctrl.skip(-10),
              ),
              IconButton(
                key: const Key('player-forward'),
                tooltip: 'Adelantar 10 s',
                icon: const Icon(Icons.forward_10),
                onPressed: () => ctrl.skip(10),
              ),
              TextButton(
                key: const Key('player-speed'),
                onPressed: ctrl.cycleSpeed,
                child: Text(
                    '${s.speed == s.speed.roundToDouble() ? s.speed.toInt() : s.speed}x'),
              ),
            ],
          ],
        ),
        if (s.message != null)
          Padding(
            padding: const EdgeInsets.only(left: 12, top: 2),
            child: Text(
              s.message!,
              key: const Key('player-message'),
              style: theme.textTheme.bodySmall?.copyWith(
                color: s.status == PlayerStatus.error
                    ? theme.colorScheme.error
                    : null,
              ),
            ),
          ),
      ],
    );
  }
}

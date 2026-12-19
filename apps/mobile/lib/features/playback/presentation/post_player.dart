import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../shared/waveform_view.dart';
import '../../posts/domain/post.dart';
import 'play_queue.dart';
import 'player_controller.dart';
import '../../reports/domain/reports.dart';
import '../../reports/presentation/report_sheet.dart';
import '../../auth/presentation/auth_controller.dart';

/// Reproductor compacto de una publicación: botón, onda con progreso, tiempo y velocidad.
class PostPlayer extends ConsumerWidget {
  const PostPlayer({super.key, required this.post, this.queue});

  final Post post;

  /// La lista en la que está esta publicación: pasa a ser la cola al tocar reproducir.
  final List<Post>? queue;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(playerControllerProvider(post));
    final ctrl = ref.read(playerControllerProvider(post).notifier);
    final theme = Theme.of(context);
    final total = post.duration.inMilliseconds;
    final progress =
        total == 0 ? 0.0 : (s.position.inMilliseconds / total).clamp(0.0, 1.0);
    final locked = s.status == PlayerStatus.locked;
    // Anterior/siguiente solo en la publicación que está sonando (o en pausa) dentro de la cola.
    final q = ref.watch(playQueueProvider);
    final inQueue = q.current?.id == post.id &&
        (s.status == PlayerStatus.playing ||
            s.status == PlayerStatus.paused ||
            s.status == PlayerStatus.loading);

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
                    onPressed: locked
                        ? null
                        : () {
                            ref
                                .read(playQueueProvider.notifier)
                                .set(queue ?? [post], post);
                            ctrl.toggle();
                          },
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
            if (inQueue && q.hasPrevious)
              IconButton(
                key: const Key('player-prev'),
                tooltip: 'Anterior',
                icon: const Icon(Icons.skip_previous),
                onPressed: () => ctrl.onNavigate?.call(-1),
              ),
            if (inQueue && q.hasNext)
              IconButton(
                key: const Key('player-next'),
                tooltip: 'Siguiente',
                icon: const Icon(Icons.skip_next),
                onPressed: () => ctrl.onNavigate?.call(1),
              ),
            if (ref.watch(authControllerProvider).valueOrNull?.username
                case final me? when me != post.authorUsername)
              ReportButton(
                  key: const Key('post-report'),
                  type: ReportTarget.post,
                  targetId: post.id,
                  size: 20),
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

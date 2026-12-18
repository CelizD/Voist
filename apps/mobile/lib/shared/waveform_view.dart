import 'package:material_ui/material_ui.dart';

/// Barras de onda. Con [progress] (0..1) colorea la parte ya reproducida.
class WaveformView extends StatelessWidget {
  const WaveformView({
    super.key,
    required this.values,
    this.maxValue = 100,
    this.progress,
    this.height = 48,
    this.barWidth = 3,
    this.gap = 2,
  });

  final List<num> values;
  final double maxValue;
  final double? progress;
  final double height;
  final double barWidth;
  final double gap;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return SizedBox(
      height: height,
      width: double.infinity,
      child: CustomPaint(
        painter: _WavePainter(
          values: values,
          maxValue: maxValue,
          progress: progress,
          active: cs.primary,
          inactive: cs.primary.withValues(alpha: 0.28),
          barWidth: barWidth,
          gap: gap,
        ),
      ),
    );
  }
}

class _WavePainter extends CustomPainter {
  _WavePainter({
    required this.values,
    required this.maxValue,
    required this.progress,
    required this.active,
    required this.inactive,
    required this.barWidth,
    required this.gap,
  });

  final List<num> values;
  final double maxValue;
  final double? progress;
  final Color active;
  final Color inactive;
  final double barWidth;
  final double gap;

  @override
  void paint(Canvas canvas, Size size) {
    if (values.isEmpty) return;
    final slot = barWidth + gap;
    final fit = (size.width / slot).floor().clamp(1, values.length);
    final step = values.length / fit;
    final paint = Paint()
      ..strokeCap = StrokeCap.round
      ..strokeWidth = barWidth;
    for (var i = 0; i < fit; i++) {
      final v =
          (values[(i * step).floor()] / maxValue).clamp(0.0, 1.0).toDouble();
      final h = (v * size.height).clamp(3.0, size.height);
      final x = i * slot + barWidth / 2;
      paint.color = progress != null && (i / fit) <= progress!
          ? active
          : (progress == null ? active : inactive);
      canvas.drawLine(Offset(x, (size.height - h) / 2),
          Offset(x, (size.height + h) / 2), paint);
    }
  }

  @override
  bool shouldRepaint(_WavePainter old) =>
      old.values != values || old.progress != progress || old.active != active;
}

import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../posts/domain/post.dart';
import '../../recorder/data/recorder_service.dart';
import '../domain/draft.dart';

/// Mínimo que debe quedar tras recortar (igual que el servidor).
const minTrim = Duration(seconds: 1);

/// Abre la hoja de recorte. Devuelve el tramo elegido, o `null` si se cancela.
/// Si se elige todo el audio, devuelve un tramo que lo cubre entero (el llamador lo trata como «sin recorte»).
Future<TrimRange?> showTrimSheet(BuildContext context,
    {required String path, required Duration duration, TrimRange? initial}) {
  return showModalBottomSheet<TrimRange>(
    context: context,
    isScrollControlled: true,
    builder: (_) => TrimSheet(path: path, duration: duration, initial: initial),
  );
}

class TrimSheet extends ConsumerStatefulWidget {
  const TrimSheet(
      {super.key, required this.path, required this.duration, this.initial});

  final String path;
  final Duration duration;
  final TrimRange? initial;

  @override
  ConsumerState<TrimSheet> createState() => _TrimSheetState();
}

class _TrimSheetState extends ConsumerState<TrimSheet> {
  late RangeValues _range;
  late final PreviewPlayer _player;
  StreamSubscription<Duration>? _pos;
  StreamSubscription<bool>? _playingSub;
  bool _playing = false;

  double get _max => widget.duration.inMilliseconds.toDouble();

  @override
  void initState() {
    super.initState();
    final i = widget.initial;
    _range = RangeValues(i?.start.inMilliseconds.toDouble() ?? 0,
        i?.end.inMilliseconds.toDouble() ?? _max);
    _player = ref.read(previewPlayerFactoryProvider)();
    _playingSub = _player.playing.listen((p) {
      if (mounted) setState(() => _playing = p);
    });
    // La escucha previa se detiene sola al llegar al final del tramo.
    _pos = _player.position.listen((p) {
      if (_playing && p.inMilliseconds >= _range.end) _player.pause();
    });
    _player.load(widget.path).catchError((Object _) {});
  }

  @override
  void dispose() {
    _pos?.cancel();
    _playingSub?.cancel();
    _player.dispose();
    super.dispose();
  }

  void _onChanged(RangeValues v) {
    // Nunca deja menos de 1 s: se empuja el extremo que no se está moviendo.
    final min = minTrim.inMilliseconds.toDouble();
    var s = v.start;
    var e = v.end;
    if (e - s < min) {
      if (s != _range.start) {
        s = (e - min).clamp(0, _max);
        e = (s + min).clamp(0, _max);
      } else {
        e = (s + min).clamp(0, _max);
        s = (e - min).clamp(0, _max);
      }
    }
    setState(() => _range = RangeValues(s, e));
  }

  Future<void> _preview() async {
    if (_playing) {
      await _player.pause();
      return;
    }
    await _player.seek(Duration(milliseconds: _range.start.round()));
    await _player.play();
  }

  Duration _d(double ms) => Duration(milliseconds: ms.round());

  @override
  Widget build(BuildContext context) {
    final length = _d(_range.end - _range.start);
    return Padding(
      padding: EdgeInsets.fromLTRB(
          24, 24, 24, 24 + MediaQuery.of(context).viewInsets.bottom),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text('Recortar audio',
              style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 16),
          RangeSlider(
            key: const Key('trim-slider'),
            values: _range,
            min: 0,
            max: _max,
            onChanged: _onChanged,
          ),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(formatDuration(_d(_range.start)),
                  key: const Key('trim-start')),
              Text('Dura ${formatDuration(length)}',
                  key: const Key('trim-length')),
              Text(formatDuration(_d(_range.end)), key: const Key('trim-end')),
            ],
          ),
          const SizedBox(height: 12),
          OutlinedButton.icon(
            key: const Key('trim-preview'),
            onPressed: _preview,
            icon: Icon(_playing ? Icons.pause : Icons.play_arrow),
            label: Text(_playing ? 'Pausar' : 'Escuchar selección'),
          ),
          const SizedBox(height: 12),
          Row(children: [
            Expanded(
              child: OutlinedButton(
                key: const Key('trim-cancel'),
                onPressed: () => Navigator.of(context).pop(),
                child: const Text('Cancelar'),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: FilledButton(
                key: const Key('trim-apply'),
                onPressed: () => Navigator.of(context)
                    .pop(TrimRange(_d(_range.start), _d(_range.end))),
                child: const Text('Aplicar'),
              ),
            ),
          ]),
        ],
      ),
    );
  }
}

/// Un tramo que cubre todo el audio equivale a no recortar.
TrimRange? effectiveTrim(TrimRange? t, Duration total) {
  if (t == null) return null;
  const tolerance = Duration(milliseconds: 50);
  return (t.start <= tolerance && t.end >= total - tolerance) ? null : t;
}

import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../playback/data/audio_engine.dart';
import '../../playback/data/audio_handler.dart';
import '../../playback/presentation/player_controller.dart';
import '../../posts/domain/post.dart';
import '../domain/profile.dart';

/// Escucha la bio de voz de un perfil (audio corto de escucha ilimitada, URL firmada).
class VoiceBioPlayer extends ConsumerStatefulWidget {
  const VoiceBioPlayer({super.key, required this.profile});

  final Profile profile;

  @override
  ConsumerState<VoiceBioPlayer> createState() => _VoiceBioPlayerState();
}

class _VoiceBioPlayerState extends ConsumerState<VoiceBioPlayer> {
  AudioEngine? _engine;
  StreamSubscription<Duration>? _pos;
  StreamSubscription<void>? _done;
  bool _playing = false;
  bool _loading = false;
  Duration _position = Duration.zero;
  String? _error;

  VoiceBio get _bio => widget.profile.voiceBio!;
  String get _tag => 'bio:${widget.profile.username}';

  Future<void> _toggle() async {
    if (_loading) return;
    if (_playing) {
      await _engine?.pause();
      setState(() => _playing = false);
      return;
    }
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      if (_engine == null) {
        final e = ref.read(audioEngineFactoryProvider)();
        _engine = e;
        _pos = e.position.listen((p) {
          if (mounted) setState(() => _position = p);
        });
        _done = e.completed.listen((_) {
          if (mounted) {
            setState(() {
              _playing = false;
              _position = Duration.zero;
            });
          }
          _disposeEngine(); // la próxima vez vuelve a cargar (la URL puede caducar)
        });
        await e.load(
          _bio.url,
          meta: AudioMeta(
              id: _tag,
              title: 'Bio de voz de ${widget.profile.name}',
              artist: widget.profile.name,
              duration: _bio.duration),
        );
      }
      ref.read(activePostProvider.notifier).state = _tag; // pausa lo demás
      await _engine!.play();
      if (mounted) setState(() => _playing = true);
    } catch (_) {
      _disposeEngine();
      if (mounted) setState(() => _error = 'No se pudo reproducir la bio');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _disposeEngine() {
    _pos?.cancel();
    _done?.cancel();
    final e = _engine;
    _engine = null;
    if (e != null) unawaited(e.dispose());
  }

  @override
  void didUpdateWidget(VoiceBioPlayer old) {
    super.didUpdateWidget(old);
    // Cambió la bio (se regrabó): se descarta lo cargado.
    if (old.profile.voiceBio?.url != widget.profile.voiceBio?.url) {
      _disposeEngine();
      _playing = false;
      _position = Duration.zero;
    }
  }

  @override
  void dispose() {
    _disposeEngine();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    ref.listen<String?>(activePostProvider, (_, id) {
      if (id != _tag && _playing) {
        _engine?.pause();
        setState(() => _playing = false);
      }
    });
    final total = _bio.durationMs;
    final progress =
        total == 0 ? 0.0 : (_position.inMilliseconds / total).clamp(0.0, 1.0);
    return Row(
      children: [
        _loading
            ? const SizedBox(
                width: 48,
                height: 48,
                child: Padding(
                    padding: EdgeInsets.all(12),
                    child: CircularProgressIndicator(strokeWidth: 2)))
            : IconButton.filledTonal(
                key: const Key('voice-bio-play'),
                tooltip: _playing ? 'Pausar bio de voz' : 'Escuchar bio de voz',
                onPressed: _toggle,
                icon: Icon(_playing ? Icons.pause : Icons.play_arrow),
              ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              LinearProgressIndicator(value: progress, minHeight: 6),
              const SizedBox(height: 4),
              Text(
                _error ??
                    '${formatDuration(_position)} / ${formatDuration(_bio.duration)}',
                key: const Key('voice-bio-status'),
                style: Theme.of(context).textTheme.bodySmall,
              ),
            ],
          ),
        ),
      ],
    );
  }
}

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../posts/data/posts_repository_impl.dart';
import '../../posts/domain/post.dart';
import 'replies_screen.dart' show VoiceComposer, maxReply;

/// Echo (F08.06): compartir una publicación pública con una reflexión de voz de hasta 2 min.
/// No copia el audio: quien oye el Echo ve una tarjeta y, para oír el original, abre el original
/// (con sus mismas reglas de OneListen).
class EchoButton extends ConsumerStatefulWidget {
  const EchoButton({super.key, required this.post});

  final Post post;

  @override
  ConsumerState<EchoButton> createState() => _EchoButtonState();
}

class _EchoButtonState extends ConsumerState<EchoButton> {
  late int _count = widget.post.echoes;

  Future<void> _share() async {
    final messenger = ScaffoldMessenger.of(context);
    final done = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (_) => VoiceComposer(
        purpose: 'POST',
        max: maxReply,
        hint: 'Toca para grabar tu reflexión (máx. 2 min)',
        submit: (assetId) async {
          await ref
              .read(postsRepositoryProvider)
              .echo(widget.post.id, assetId: assetId);
        },
      ),
    );
    if (done == true) {
      if (mounted) setState(() => _count++);
      messenger
        ..hideCurrentSnackBar()
        ..showSnackBar(
            const SnackBar(content: Text('Compartido en tu perfil')));
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.post;
    // Solo lo público y que no sea ya un Echo (la cadena no crece).
    if (p.audience != 'PUBLIC' || p.echoOf != null) {
      return const SizedBox.shrink();
    }
    return TextButton.icon(
      key: Key('echo-${p.id}'),
      onPressed: _share,
      icon: const Icon(Icons.repeat),
      label: Text('$_count'),
    );
  }
}

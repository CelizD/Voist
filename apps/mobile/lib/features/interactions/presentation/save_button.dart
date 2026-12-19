import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/network/api_client.dart';
import '../../posts/domain/post.dart';
import '../data/interactions_repository_impl.dart';

/// Marcador para guardar la publicación (privado). Optimista; revierte si el servidor falla.
class SaveButton extends ConsumerStatefulWidget {
  const SaveButton({super.key, required this.post});

  final Post post;

  @override
  ConsumerState<SaveButton> createState() => _SaveButtonState();
}

class _SaveButtonState extends ConsumerState<SaveButton> {
  late bool _saved = widget.post.saved;
  bool _busy = false;

  Future<void> _toggle() async {
    if (_busy) return;
    final was = _saved;
    setState(() {
      _busy = true;
      _saved = !was;
    });
    try {
      final repo = ref.read(interactionsRepositoryProvider);
      if (was) {
        await repo.unsave(widget.post.id);
      } else {
        await repo.save(widget.post.id);
      }
    } catch (e) {
      if (!mounted) return;
      setState(() => _saved = was);
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(toApiException(e).message)));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => IconButton(
        key: Key('save-${widget.post.id}'),
        tooltip: _saved ? 'Quitar de guardados' : 'Guardar',
        onPressed: _toggle,
        icon: Icon(_saved ? Icons.bookmark : Icons.bookmark_border),
      );
}

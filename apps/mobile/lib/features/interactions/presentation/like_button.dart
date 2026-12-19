import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/network/api_client.dart';
import '../../posts/domain/post.dart';
import '../data/interactions_repository_impl.dart';

/// Corazón con contador. Responde al instante (optimista) y revierte si el servidor falla;
/// ignora toques mientras hay una petición en curso para no desordenar el estado.
class LikeButton extends ConsumerStatefulWidget {
  const LikeButton({super.key, required this.post});

  final Post post;

  @override
  ConsumerState<LikeButton> createState() => _LikeButtonState();
}

class _LikeButtonState extends ConsumerState<LikeButton> {
  late bool _liked = widget.post.liked;
  late int _count = widget.post.likes;
  bool _busy = false;

  Future<void> _toggle() async {
    if (_busy) return;
    final wasLiked = _liked;
    final wasCount = _count;
    setState(() {
      _busy = true;
      _liked = !wasLiked;
      _count = wasCount + (wasLiked ? -1 : 1);
    });
    try {
      final repo = ref.read(interactionsRepositoryProvider);
      final total = wasLiked
          ? await repo.unlike(widget.post.id)
          : await repo.like(widget.post.id);
      if (mounted) {
        setState(() => _count = total); // el servidor manda el total real
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _liked = wasLiked;
        _count = wasCount;
      });
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(toApiException(e).message)));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return TextButton.icon(
      key: Key('like-${widget.post.id}'),
      onPressed: _toggle,
      icon: Icon(_liked ? Icons.favorite : Icons.favorite_border,
          color: _liked ? Theme.of(context).colorScheme.error : null),
      label: Text('$_count', key: Key('like-count-${widget.post.id}')),
    );
  }
}

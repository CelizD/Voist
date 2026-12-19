import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/network/api_client.dart';
import '../../posts/domain/post.dart';
import '../../profile/presentation/profile_screen.dart' show PostTile;
import '../data/interactions_repository_impl.dart';

/// Publicaciones guardadas, la más reciente primero, paginadas.
class SavedScreen extends ConsumerStatefulWidget {
  const SavedScreen({super.key});

  @override
  ConsumerState<SavedScreen> createState() => _SavedScreenState();
}

class _SavedScreenState extends ConsumerState<SavedScreen> {
  final List<Post> _items = [];
  String? _next;
  bool _loading = true;
  bool _more = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load({bool more = false}) async {
    setState(() {
      _error = null;
      if (more) {
        _more = true;
      } else {
        _loading = true;
      }
    });
    try {
      final page = await ref
          .read(interactionsRepositoryProvider)
          .saved(cursor: more ? _next : null);
      if (!mounted) return;
      setState(() {
        if (!more) _items.clear();
        _items.addAll(page.items);
        _next = page.nextCursor;
      });
    } catch (e) {
      if (mounted) setState(() => _error = toApiException(e).message);
    } finally {
      if (mounted) {
        setState(() {
          _loading = false;
          _more = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    Widget body;
    if (_loading) {
      body = const Center(child: CircularProgressIndicator());
    } else if (_error != null && _items.isEmpty) {
      body = Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Text(_error!, key: const Key('saved-error')),
          TextButton(
              key: const Key('saved-retry'),
              onPressed: _load,
              child: const Text('Reintentar')),
        ]),
      );
    } else if (_items.isEmpty) {
      body = const Center(
          child: Text('Aún no has guardado nada', key: Key('saved-empty')));
    } else {
      body = ListView(
        padding: const EdgeInsets.all(8),
        children: [
          for (final p in _items) PostTile(post: p, queue: _items),
          if (_next != null)
            TextButton(
              key: const Key('saved-more'),
              onPressed: _more ? null : () => _load(more: true),
              child: const Text('Cargar más'),
            ),
        ],
      );
    }
    return Scaffold(appBar: AppBar(title: const Text('Guardados')), body: body);
  }
}

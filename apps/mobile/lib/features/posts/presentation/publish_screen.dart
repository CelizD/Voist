import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../drafts/data/file_draft_store.dart';
import '../../drafts/domain/draft.dart';
import '../../profile/presentation/profile_providers.dart';
import '../domain/post.dart';
import 'publish_controller.dart';

class PublishArgs {
  const PublishArgs({
    required this.path,
    required this.duration,
    this.trim,
    this.draft,
  });

  factory PublishArgs.fromDraft(Draft d) => PublishArgs(
        path: d.audioPath,
        duration: d.duration,
        trim: d.trim,
        draft: d,
      );

  final String path;

  /// Duración del archivo grabado (sin recortar).
  final Duration duration;
  final TrimRange? trim;

  /// Borrador de origen: se rellena el formulario y se borra al publicar.
  final Draft? draft;

  Duration get effectiveDuration => trim?.length ?? duration;
}

class PublishScreen extends ConsumerStatefulWidget {
  const PublishScreen({super.key, required this.args});

  final PublishArgs args;

  @override
  ConsumerState<PublishScreen> createState() => _PublishScreenState();
}

class _PublishScreenState extends ConsumerState<PublishScreen> {
  late final _title = TextEditingController(text: widget.args.draft?.title);
  late final _description =
      TextEditingController(text: widget.args.draft?.description);
  late String? _category = widget.args.draft?.category;
  late String _audience = widget.args.draft?.audience ?? 'PUBLIC';
  late bool _oneListen = widget.args.draft?.oneListen ?? false;
  late String _replyPolicy = widget.args.draft?.replyPolicy ?? 'EVERYONE';
  late final String _draftId =
      widget.args.draft?.id ?? 'd${DateTime.now().microsecondsSinceEpoch}';
  bool _savingDraft = false;

  @override
  void dispose() {
    _title.dispose();
    _description.dispose();
    super.dispose();
  }

  void _submit() {
    ref.read(publishControllerProvider.notifier).publish(
          PublishRequest(
            path: widget.args.path,
            title: _title.text,
            description: _description.text,
            category: _category,
            audience: _audience,
            oneListen: _oneListen,
            replyPolicy: _replyPolicy,
            trim: widget.args.trim,
          ),
        );
  }

  Future<void> _saveDraft() async {
    setState(() => _savingDraft = true);
    try {
      await ref.read(draftStoreProvider).save(Draft(
            id: _draftId,
            audioPath: widget.args.draft?.audioPath ?? widget.args.path,
            duration: widget.args.duration,
            updatedAt: DateTime.now(),
            trim: widget.args.trim,
            title: _title.text,
            description: _description.text,
            category: _category,
            audience: _audience,
            oneListen: _oneListen,
            replyPolicy: _replyPolicy,
          ));
      ref.invalidate(draftsProvider);
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(const SnackBar(content: Text('Borrador guardado')));
      }
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('No se pudo guardar el borrador')));
      }
    } finally {
      if (mounted) setState(() => _savingDraft = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(publishControllerProvider);
    ref.listen(publishControllerProvider, (prev, next) {
      if (next.stage == PublishStage.done) {
        // Ya publicado: el borrador (y su audio) sobra.
        ref
            .read(draftStoreProvider)
            .delete(_draftId)
            // Un fallo al limpiar el borrador no debe afectar a lo ya publicado.
            .catchError((Object _) {})
            .whenComplete(() => ref.invalidate(draftsProvider));
        ref.invalidate(userPostsProvider);
        context.go('/profile');
      }
    });
    final busy = s.busy;
    return Scaffold(
      appBar: AppBar(title: const Text('Publicar')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text(
            'Audio de ${formatDuration(widget.args.effectiveDuration)}'
            '${widget.args.trim != null ? ' (recortado)' : ''}',
            key: const Key('pub-duration'),
          ),
          const SizedBox(height: 12),
          TextField(
            key: const Key('pub-title'),
            controller: _title,
            enabled: !busy,
            maxLength: 100,
            decoration: const InputDecoration(labelText: 'Título (opcional)'),
          ),
          TextField(
            key: const Key('pub-description'),
            controller: _description,
            enabled: !busy,
            maxLength: 500,
            maxLines: 3,
            decoration: const InputDecoration(
              labelText: 'Descripción (opcional)',
              helperText: 'Usa #etiquetas para que te encuentren',
            ),
          ),
          const SizedBox(height: 8),
          DropdownButtonFormField<String?>(
            key: const Key('pub-category'),
            initialValue: _category,
            decoration: const InputDecoration(labelText: 'Categoría'),
            items: [
              const DropdownMenuItem<String?>(
                  value: null, child: Text('Sin categoría')),
              for (final c in categories)
                DropdownMenuItem<String?>(value: c, child: Text(c)),
            ],
            onChanged: busy ? null : (v) => setState(() => _category = v),
          ),
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            key: const Key('pub-audience'),
            initialValue: _audience,
            decoration:
                const InputDecoration(labelText: '¿Quién puede escucharlo?'),
            items: [
              for (final e in audienceLabels.entries)
                DropdownMenuItem<String>(value: e.key, child: Text(e.value)),
            ],
            onChanged:
                busy ? null : (v) => setState(() => _audience = v ?? 'PUBLIC'),
          ),
          DropdownButtonFormField<String>(
            key: const Key('pub-reply-policy'),
            initialValue: _replyPolicy,
            decoration:
                const InputDecoration(labelText: '¿Quién puede responder?'),
            items: [
              for (final e in replyPolicyLabels.entries)
                DropdownMenuItem<String>(value: e.key, child: Text(e.value)),
            ],
            onChanged: busy
                ? null
                : (v) => setState(() => _replyPolicy = v ?? 'EVERYONE'),
          ),
          SwitchListTile(
            key: const Key('pub-onelisten'),
            contentPadding: EdgeInsets.zero,
            value: _oneListen,
            onChanged: busy ? null : (v) => setState(() => _oneListen = v),
            title: const Text('OneListen'),
            subtitle: const Text(
                'Cada persona lo escucha una sola vez. No se puede cambiar después.'),
          ),
          const SizedBox(height: 16),
          if (busy) _StageIndicator(s),
          if (s.error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(
                s.error!,
                key: const Key('pub-error'),
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
            ),
          OutlinedButton(
            key: const Key('pub-save-draft'),
            onPressed: busy || _savingDraft ? null : _saveDraft,
            child: const Text('Guardar borrador'),
          ),
          const SizedBox(height: 8),
          FilledButton(
            key: const Key('pub-submit'),
            onPressed: busy ? null : _submit,
            child:
                Text(s.stage == PublishStage.error ? 'Reintentar' : 'Publicar'),
          ),
        ],
      ),
    );
  }
}

class _StageIndicator extends StatelessWidget {
  const _StageIndicator(this.s);

  final PublishState s;

  @override
  Widget build(BuildContext context) {
    final label = switch (s.stage) {
      PublishStage.uploading =>
        'Subiendo audio… ${(s.progress * 100).round()}%',
      PublishStage.processing => 'Procesando audio…',
      _ => 'Publicando…',
    };
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label, key: const Key('pub-stage')),
          const SizedBox(height: 8),
          LinearProgressIndicator(
              value: s.stage == PublishStage.uploading ? s.progress : null),
        ],
      ),
    );
  }
}

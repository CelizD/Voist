import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/network/api_client.dart';
import '../data/sanctions_repository_impl.dart';
import '../domain/sanctions.dart';

String _date(DateTime d) =>
    '${d.day.toString().padLeft(2, '0')}/${d.month.toString().padLeft(2, '0')}/${d.year}';

/// Historial de sanciones propio y apelaciones (F11.18-F11.19). Con [credentials] sirve a quien tiene la
/// cuenta suspendida y no puede iniciar sesión.
class SanctionsScreen extends ConsumerStatefulWidget {
  const SanctionsScreen({super.key, this.credentials});

  final AppealCredentials? credentials;

  @override
  ConsumerState<SanctionsScreen> createState() => _SanctionsScreenState();
}

class _SanctionsScreenState extends ConsumerState<SanctionsScreen> {
  List<Sanction>? _items;
  String? _error;
  String? _notice;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final repo = ref.read(sanctionsRepositoryProvider);
    try {
      final c = widget.credentials;
      final items =
          c == null ? await repo.mine() : await repo.withCredentials(c);
      if (mounted) {
        setState(() {
          _items = items;
          _error = null;
        });
      }
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  Future<void> _appeal(Sanction s) async {
    final text = await showDialog<String>(
      context: context,
      builder: (_) => const _AppealDialog(),
    );
    if (text == null || !mounted) return;
    final repo = ref.read(sanctionsRepositoryProvider);
    try {
      final c = widget.credentials;
      if (c == null) {
        await repo.appeal(s.id, text);
      } else {
        await repo.appealWithCredentials(c, s.id, text);
      }
      if (mounted) {
        setState(() =>
            _notice = 'Recibimos tu apelación. Te avisaremos del resultado.');
      }
      await _load();
    } on ApiException catch (e) {
      if (mounted) setState(() => _notice = e.message);
    }
  }

  String _state(Sanction s) {
    if (s.revoked) return 'Revocada';
    if (s.active) {
      final until = s.expiresAt;
      return until == null ? 'Vigente' : 'Vigente hasta ${_date(until)}';
    }
    return s.type == SanctionType.suspension ? 'Cumplida' : 'Registrada';
  }

  String? _appealText(Sanction s) => switch (s.appealStatus) {
        'OPEN' => 'Apelación en revisión',
        'UPHELD' => 'Apelación rechazada: se mantiene la decisión',
        'OVERTURNED' => 'Apelación aceptada: sanción revocada',
        _ => null,
      };

  @override
  Widget build(BuildContext context) {
    final items = _items;
    return Scaffold(
      appBar: AppBar(title: const Text('Sanciones y apelaciones')),
      body: _error != null
          ? Center(
              child: Column(mainAxisSize: MainAxisSize.min, children: [
              Text(_error!, key: const Key('sanc-error')),
              TextButton(onPressed: _load, child: const Text('Reintentar')),
            ]))
          : items == null
              ? const Center(child: CircularProgressIndicator())
              : items.isEmpty
                  ? const Center(
                      child: Text(
                          'No tienes sanciones. ¡Gracias por cuidar la comunidad!',
                          key: Key('sanc-empty')))
                  : ListView(
                      padding: const EdgeInsets.all(16),
                      children: [
                        if (_notice != null)
                          Padding(
                            padding: const EdgeInsets.only(bottom: 12),
                            child:
                                Text(_notice!, key: const Key('sanc-notice')),
                          ),
                        for (final s in items)
                          Card(
                            key: Key('sanc-${s.id}'),
                            child: Padding(
                              padding: const EdgeInsets.all(12),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                      '${s.type.label} · ${_date(s.createdAt)}',
                                      style: Theme.of(context)
                                          .textTheme
                                          .titleMedium),
                                  const SizedBox(height: 4),
                                  Text(s.reason),
                                  const SizedBox(height: 4),
                                  Text(_state(s),
                                      key: Key('sanc-state-${s.id}'),
                                      style: Theme.of(context)
                                          .textTheme
                                          .bodySmall),
                                  if (_appealText(s) != null)
                                    Text(_appealText(s)!,
                                        key: Key('sanc-appeal-${s.id}')),
                                  if (s.appealable)
                                    Align(
                                      alignment: Alignment.centerRight,
                                      child: TextButton(
                                        key: Key('appeal-${s.id}'),
                                        onPressed: () => _appeal(s),
                                        child: const Text('Apelar'),
                                      ),
                                    ),
                                ],
                              ),
                            ),
                          ),
                      ],
                    ),
    );
  }
}

class _AppealDialog extends StatefulWidget {
  const _AppealDialog();

  @override
  State<_AppealDialog> createState() => _AppealDialogState();
}

class _AppealDialogState extends State<_AppealDialog> {
  final _text = TextEditingController();
  String? _error;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
        title: const Text('Apelar esta sanción'),
        content: TextField(
          key: const Key('appeal-text'),
          controller: _text,
          maxLines: 4,
          maxLength: 1000,
          decoration: InputDecoration(
            hintText: 'Cuéntanos por qué crees que fue un error',
            errorText: _error,
          ),
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(context),
              child: const Text('Cancelar')),
          FilledButton(
            key: const Key('appeal-send'),
            onPressed: () {
              if (_text.text.trim().length < 10) {
                return setState(() => _error =
                    'Cuéntanos con más detalle (mínimo 10 caracteres)');
              }
              Navigator.pop(context, _text.text);
            },
            child: const Text('Enviar apelación'),
          ),
        ],
      );
}

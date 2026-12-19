import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/network/api_client.dart';
import '../data/reports_repository_impl.dart';
import '../domain/reports.dart';

/// Botón de bandera que abre la hoja para denunciar [type] con id [targetId].
class ReportButton extends ConsumerWidget {
  const ReportButton({
    super.key,
    required this.type,
    required this.targetId,
    this.size,
  });

  final ReportTarget type;
  final String targetId;
  final double? size;

  @override
  Widget build(BuildContext context, WidgetRef ref) => IconButton(
        tooltip: 'Denunciar',
        visualDensity: VisualDensity.compact,
        iconSize: size,
        icon: const Icon(Icons.flag_outlined),
        onPressed: () => showReportSheet(context, type, targetId),
      );
}

/// Abre la hoja de denuncia; devuelve `true` si se envió.
Future<bool?> showReportSheet(
        BuildContext context, ReportTarget type, String targetId) =>
    showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (_) => ReportSheet(type: type, targetId: targetId),
    );

class ReportSheet extends ConsumerStatefulWidget {
  const ReportSheet({super.key, required this.type, required this.targetId});

  final ReportTarget type;
  final String targetId;

  @override
  ConsumerState<ReportSheet> createState() => _ReportSheetState();
}

class _ReportSheetState extends ConsumerState<ReportSheet> {
  ReportReason? _reason;
  final _details = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _details.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final reason = _reason;
    if (reason == null) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(reportsRepositoryProvider)
          .report(widget.type, widget.targetId, reason, details: _details.text);
      if (!mounted) return;
      final messenger = ScaffoldMessenger.of(context);
      Navigator.of(context).pop(true);
      messenger
        ..hideCurrentSnackBar()
        ..showSnackBar(
            const SnackBar(content: Text('Gracias, revisaremos tu denuncia')));
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = toApiException(e).message;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.only(
            left: 16,
            right: 16,
            top: 16,
            bottom: MediaQuery.of(context).viewInsets.bottom + 16),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('¿Por qué lo denuncias?',
                  style: theme.textTheme.titleMedium),
              const SizedBox(height: 8),
              RadioGroup<ReportReason>(
                groupValue: _reason,
                onChanged: (v) {
                  if (!_busy) setState(() => _reason = v);
                },
                child: Column(children: [
                  for (final r in ReportReason.values)
                    RadioListTile<ReportReason>(
                      key: Key('report-reason-${r.api}'),
                      dense: true,
                      value: r,
                      title: Text(r.label),
                    ),
                ]),
              ),
              TextField(
                key: const Key('report-details'),
                controller: _details,
                maxLength: 500,
                maxLines: 2,
                enabled: !_busy,
                decoration: const InputDecoration(
                    labelText: 'Detalles (opcional)',
                    border: OutlineInputBorder()),
              ),
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Text(_error!,
                      key: const Key('report-error'),
                      style: TextStyle(color: theme.colorScheme.error)),
                ),
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  key: const Key('report-send'),
                  onPressed: _reason == null || _busy ? null : _send,
                  child: _busy
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2))
                      : const Text('Enviar denuncia'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

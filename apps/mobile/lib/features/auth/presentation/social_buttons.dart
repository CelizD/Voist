import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/network/api_client.dart';
import '../data/social_sign_in.dart';
import '../domain/birth_date.dart';
import 'auth_controller.dart';

/// «Continuar con Google / Apple». Solo muestra los proveedores configurados en este dispositivo.
class SocialButtons extends ConsumerStatefulWidget {
  const SocialButtons({super.key, required this.onError});

  /// Recibe el mensaje de error (o `null` al empezar de nuevo).
  final void Function(String? message) onError;

  @override
  ConsumerState<SocialButtons> createState() => _SocialButtonsState();
}

class _SocialButtonsState extends ConsumerState<SocialButtons> {
  SocialProvider? _busy;

  /// Pide aceptar los términos y la fecha de nacimiento; devuelve la fecha (`YYYY-MM-DD`) o `null` si cancela.
  Future<String?> _confirmSignup(SocialProvider p) => showDialog<String>(
        context: context,
        builder: (_) => _SignupDialog(provider: p),
      );

  Future<void> _go(SocialProvider p) async {
    widget.onError(null);
    setState(() => _busy = p);
    try {
      await ref
          .read(authControllerProvider.notifier)
          .socialLogin(p, confirmSignup: () => _confirmSignup(p));
    } on ApiException catch (e) {
      widget.onError(e.status == 501
          ? 'El inicio de sesión con ${p.label} aún no está disponible'
          : e.message);
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final providers = ref.watch(socialProvidersProvider).valueOrNull ?? {};
    if (providers.isEmpty) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: 16),
        const Row(children: [
          Expanded(child: Divider()),
          Padding(
              padding: EdgeInsets.symmetric(horizontal: 8), child: Text('o')),
          Expanded(child: Divider()),
        ]),
        const SizedBox(height: 8),
        for (final p in SocialProvider.values)
          if (providers.contains(p))
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: OutlinedButton.icon(
                key: Key('social-${p.path}'),
                onPressed: _busy == null ? () => _go(p) : null,
                icon: _busy == p
                    ? const SizedBox(
                        height: 18,
                        width: 18,
                        child: CircularProgressIndicator(strokeWidth: 2))
                    : Icon(p == SocialProvider.google
                        ? Icons.g_mobiledata
                        : Icons.apple),
                label: Text('Continuar con ${p.label}'),
              ),
            ),
      ],
    );
  }
}

class _SignupDialog extends StatefulWidget {
  const _SignupDialog({required this.provider});

  final SocialProvider provider;

  @override
  State<_SignupDialog> createState() => _SignupDialogState();
}

class _SignupDialogState extends State<_SignupDialog> {
  final _birth = TextEditingController();
  String? _error;

  @override
  void dispose() {
    _birth.dispose();
    super.dispose();
  }

  void _accept() {
    final err = validateBirthDate(_birth.text);
    if (err != null) return setState(() => _error = err);
    Navigator.pop(context, birthDateToApi(parseBirthDate(_birth.text)!));
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
        title: Text('Crear cuenta con ${widget.provider.label}'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
                'Aún no tienes cuenta en voist. Para crearla debes aceptar los términos y la política de privacidad, y decirnos tu fecha de nacimiento.'),
            const SizedBox(height: 12),
            TextField(
              key: const Key('social-birth'),
              controller: _birth,
              keyboardType: TextInputType.datetime,
              decoration: InputDecoration(
                labelText: 'Fecha de nacimiento (DD/MM/AAAA)',
                errorText: _error,
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
              key: const Key('social-terms-cancel'),
              onPressed: () => Navigator.pop(context),
              child: const Text('Cancelar')),
          FilledButton(
              key: const Key('social-terms-accept'),
              onPressed: _accept,
              child: const Text('Acepto')),
        ],
      );
}

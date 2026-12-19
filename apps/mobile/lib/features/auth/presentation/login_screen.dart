import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/network/api_client.dart';
import 'auth_controller.dart';
import 'auth_widgets.dart';
import 'social_buttons.dart';

class LoginScreen extends ConsumerStatefulWidget {
  const LoginScreen({super.key});

  @override
  ConsumerState<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends ConsumerState<LoginScreen> {
  final _form = GlobalKey<FormState>();
  final _id = TextEditingController();
  final _pass = TextEditingController();
  bool _busy = false;
  String? _error;
  bool _suspended = false;

  @override
  void dispose() {
    _id.dispose();
    _pass.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
      _suspended = false;
    });
    try {
      await ref
          .read(authControllerProvider.notifier)
          .login(_id.text, _pass.text);
    } on ApiException catch (e) {
      if (mounted) {
        setState(() {
          _suspended = e.code == 'ACCOUNT_SUSPENDED';
          _error = _suspended ? suspensionMessage(e) : e.message;
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AuthScaffold(
      title: 'Inicia sesión',
      children: [
        Form(
          key: _form,
          child: Column(
            children: [
              TextFormField(
                key: const Key('login-id'),
                controller: _id,
                keyboardType: TextInputType.emailAddress,
                autofillHints: const [AutofillHints.username],
                decoration:
                    const InputDecoration(labelText: 'Correo o usuario'),
                validator: (v) => (v == null || v.trim().isEmpty)
                    ? 'Escribe tu correo o usuario'
                    : null,
              ),
              const SizedBox(height: 12),
              TextFormField(
                key: const Key('login-password'),
                controller: _pass,
                obscureText: true,
                autofillHints: const [AutofillHints.password],
                decoration: const InputDecoration(labelText: 'Contraseña'),
                validator: (v) =>
                    (v == null || v.isEmpty) ? 'Escribe tu contraseña' : null,
                onFieldSubmitted: (_) => _submit(),
              ),
            ],
          ),
        ),
        const SizedBox(height: 16),
        ErrorText(_error),
        if (_suspended)
          OutlinedButton(
            key: const Key('login-appeal'),
            onPressed: () => context.push('/appeal',
                extra: (identifier: _id.text.trim(), password: _pass.text)),
            child: const Text('Ver sanciones y apelar'),
          ),
        FilledButton(
          key: const Key('login-submit'),
          onPressed: _busy ? null : _submit,
          child: _busy
              ? const SizedBox(
                  height: 18,
                  width: 18,
                  child: CircularProgressIndicator(strokeWidth: 2))
              : const Text('Entrar'),
        ),
        SocialButtons(onError: (m) => setState(() => _error = m)),
        TextButton(
          onPressed: _busy ? null : () => context.go('/register'),
          child: const Text('Crear cuenta'),
        ),
      ],
    );
  }
}

/// Explica una cuenta suspendida: si es definitiva o hasta cuándo dura.
String suspensionMessage(ApiException e) {
  if (e.data?['banned'] == true) {
    return 'Tu cuenta fue dada de baja por incumplir las normas de la comunidad.';
  }
  final until = DateTime.tryParse('${e.data?['until'] ?? ''}')?.toLocal();
  if (until == null) return e.message;
  final d = until.day.toString().padLeft(2, '0');
  final m = until.month.toString().padLeft(2, '0');
  return 'Tu cuenta está suspendida hasta el $d/$m/${until.year} por incumplir las normas de la comunidad.';
}

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/network/api_client.dart';
import '../domain/birth_date.dart';
import 'auth_controller.dart';
import 'auth_widgets.dart';
import 'social_buttons.dart';

final _usernameRe = RegExp(r'^[a-z0-9_]{3,20}$');
final _emailRe = RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$');

class RegisterScreen extends ConsumerStatefulWidget {
  const RegisterScreen({super.key});

  @override
  ConsumerState<RegisterScreen> createState() => _RegisterScreenState();
}

class _RegisterScreenState extends ConsumerState<RegisterScreen> {
  final _form = GlobalKey<FormState>();
  final _email = TextEditingController();
  final _username = TextEditingController();
  final _pass = TextEditingController();
  final _birth = TextEditingController();
  bool _terms = false;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _email.dispose();
    _username.dispose();
    _pass.dispose();
    _birth.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_form.currentState!.validate()) return;
    if (!_terms) {
      setState(() =>
          _error = 'Debes aceptar los términos y la política de privacidad');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(authControllerProvider.notifier).register(
            email: _email.text,
            username: _username.text,
            password: _pass.text,
            birthDate: birthDateToApi(parseBirthDate(_birth.text)!),
          );
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AuthScaffold(
      title: 'Crea tu cuenta',
      children: [
        Form(
          key: _form,
          child: Column(
            children: [
              TextFormField(
                key: const Key('reg-email'),
                controller: _email,
                keyboardType: TextInputType.emailAddress,
                decoration: const InputDecoration(labelText: 'Correo'),
                validator: (v) => _emailRe.hasMatch((v ?? '').trim())
                    ? null
                    : 'Correo no válido',
              ),
              const SizedBox(height: 12),
              TextFormField(
                key: const Key('reg-username'),
                controller: _username,
                decoration: const InputDecoration(
                  labelText: 'Usuario',
                  helperText: '3-20 caracteres: a-z, 0-9 o _',
                ),
                validator: (v) =>
                    _usernameRe.hasMatch((v ?? '').trim().toLowerCase())
                        ? null
                        : 'Usuario no válido',
              ),
              const SizedBox(height: 12),
              TextFormField(
                key: const Key('reg-password'),
                controller: _pass,
                obscureText: true,
                decoration: const InputDecoration(labelText: 'Contraseña'),
                validator: (v) =>
                    (v ?? '').length >= 8 ? null : 'Mínimo 8 caracteres',
              ),
              const SizedBox(height: 12),
              TextFormField(
                key: const Key('reg-birth'),
                controller: _birth,
                keyboardType: TextInputType.datetime,
                decoration: const InputDecoration(
                  labelText: 'Fecha de nacimiento',
                  helperText: 'DD/MM/AAAA · solo para comprobar tu edad',
                ),
                validator: validateBirthDate,
              ),
            ],
          ),
        ),
        CheckboxListTile(
          key: const Key('reg-terms'),
          contentPadding: EdgeInsets.zero,
          controlAffinity: ListTileControlAffinity.leading,
          value: _terms,
          onChanged: _busy ? null : (v) => setState(() => _terms = v ?? false),
          title: const Text('Acepto los términos y la política de privacidad'),
        ),
        TextButton(
          key: const Key('reg-policies'),
          onPressed: () => context.push('/policies'),
          child: const Text('Normas de la comunidad'),
        ),
        ErrorText(_error),
        FilledButton(
          key: const Key('reg-submit'),
          onPressed: _busy ? null : _submit,
          child: _busy
              ? const SizedBox(
                  height: 18,
                  width: 18,
                  child: CircularProgressIndicator(strokeWidth: 2))
              : const Text('Crear cuenta'),
        ),
        SocialButtons(onError: (m) => setState(() => _error = m)),
        TextButton(
          onPressed: _busy ? null : () => context.go('/login'),
          child: const Text('Ya tengo cuenta'),
        ),
      ],
    );
  }
}

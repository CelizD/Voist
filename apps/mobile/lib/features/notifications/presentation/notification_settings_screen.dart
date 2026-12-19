import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/network/api_client.dart';
import '../data/notifications_repository_impl.dart';
import '../domain/notifications.dart';

/// Qué avisos quiere la persona, si suena el móvil y en qué horas calla.
class NotificationSettingsScreen extends ConsumerStatefulWidget {
  const NotificationSettingsScreen({super.key});

  @override
  ConsumerState<NotificationSettingsScreen> createState() =>
      _NotificationSettingsScreenState();
}

class _NotificationSettingsScreenState
    extends ConsumerState<NotificationSettingsScreen> {
  NotificationPrefs? _prefs;
  String? _error;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final p = await ref.read(notificationsRepositoryProvider).preferences();
      if (mounted) setState(() => _prefs = p);
    } catch (e) {
      if (mounted) setState(() => _error = toApiException(e).message);
    }
  }

  /// Cambio optimista: se ve al instante y vuelve atrás si el servidor lo rechaza.
  Future<void> _change(NotificationPrefs next) async {
    final before = _prefs!;
    setState(() {
      _prefs = next;
      _saving = true;
    });
    try {
      final saved = await ref
          .read(notificationsRepositoryProvider)
          .savePreferences(next,
              utcOffsetMin: DateTime.now().timeZoneOffset.inMinutes);
      if (mounted) setState(() => _prefs = saved);
    } catch (e) {
      if (!mounted) return;
      setState(() => _prefs = before);
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(toApiException(e).message)));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _pick(bool start) async {
    final p = _prefs!;
    final current = (start ? p.quietStart : p.quietEnd) ?? (start ? 1320 : 420);
    final t = await showTimePicker(
      context: context,
      initialTime: TimeOfDay(hour: current ~/ 60, minute: current % 60),
    );
    if (t == null) return;
    final minutes = t.hour * 60 + t.minute;
    await _change(start
        ? p.copyWith(
            quietStart: minutes, quietEnd: p.quietEnd ?? 420) // fin por defecto
        : p.copyWith(quietEnd: minutes, quietStart: p.quietStart ?? 1320));
  }

  @override
  Widget build(BuildContext context) {
    final p = _prefs;
    Widget body;
    if (_error != null && p == null) {
      body = Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Text(_error!, key: const Key('prefs-error')),
          TextButton(
              key: const Key('prefs-retry'),
              onPressed: _load,
              child: const Text('Reintentar')),
        ]),
      );
    } else if (p == null) {
      body = const Center(child: CircularProgressIndicator());
    } else {
      SwitchListTile sw(String key, String title, bool value,
              NotificationPrefs Function(bool) apply) =>
          SwitchListTile(
            key: Key(key),
            title: Text(title),
            value: value,
            onChanged: _saving ? null : (v) => _change(apply(v)),
          );
      body = ListView(children: [
        const Padding(
          padding: EdgeInsets.fromLTRB(16, 16, 16, 4),
          child: Text('Qué quieres que te avisemos'),
        ),
        sw('pref-follows', 'Seguidores y solicitudes', p.follows,
            (v) => p.copyWith(follows: v)),
        sw('pref-likes', 'Me gusta', p.likes, (v) => p.copyWith(likes: v)),
        sw('pref-replies', 'Respuestas', p.replies,
            (v) => p.copyWith(replies: v)),
        sw('pref-mentions', 'Menciones', p.mentions,
            (v) => p.copyWith(mentions: v)),
        sw('pref-messages', 'Mensajes de voz (en el móvil)', p.messages,
            (v) => p.copyWith(messages: v)),
        const Divider(),
        sw('pref-push', 'Notificaciones en el móvil', p.push,
            (v) => p.copyWith(push: v)),
        SwitchListTile(
          key: const Key('pref-quiet'),
          title: const Text('Horario de silencio'),
          subtitle: Text(p.hasQuietHours
              ? 'De ${formatMinutes(p.quietStart!)} a ${formatMinutes(p.quietEnd!)}: '
                  'no suena el móvil, los avisos te esperan en la bandeja'
              : 'Sin horario'),
          value: p.hasQuietHours,
          onChanged: _saving
              ? null
              : (v) => _change(v
                  ? p.copyWith(quietStart: 1320, quietEnd: 420)
                  : p.copyWith(clearQuiet: true)),
        ),
        if (p.hasQuietHours)
          Row(children: [
            const SizedBox(width: 16),
            OutlinedButton(
                key: const Key('quiet-start'),
                onPressed: _saving ? null : () => _pick(true),
                child: Text('Desde ${formatMinutes(p.quietStart!)}')),
            const SizedBox(width: 12),
            OutlinedButton(
                key: const Key('quiet-end'),
                onPressed: _saving ? null : () => _pick(false),
                child: Text('Hasta ${formatMinutes(p.quietEnd!)}')),
          ]),
      ]);
    }
    return Scaffold(
        appBar: AppBar(title: const Text('Preferencias de avisos')),
        body: body);
  }
}

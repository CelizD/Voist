import 'dart:async';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../app/router.dart';
import '../../../core/navigation/deep_links.dart';
import '../../auth/presentation/auth_controller.dart';
import 'notifications_repository_impl.dart';

/// Origen del token de notificaciones push del dispositivo (FCM/APNs).
///
/// La implementación real necesita un proyecto de Firebase (`google-services.json`,
/// `GoogleService-Info.plist` y la clave APNs), que no está en el repositorio: mientras
/// tanto no hay token y el registro simplemente no ocurre.
abstract class PushTokenSource {
  Future<String?> token();

  /// El sistema puede renovar el token.
  Stream<String> get refreshed;
}

class NoPushTokenSource implements PushTokenSource {
  @override
  Future<String?> token() async => null;

  @override
  Stream<String> get refreshed => const Stream.empty();
}

/// Enlaces de las notificaciones push que la persona toca (F10.11): con la app en segundo plano o cerrada.
/// Como el token, depende de Firebase; sin él no llega ninguno.
abstract class PushOpenSource {
  /// Enlace de la notificación que abrió la app desde cerrada, si la hubo.
  Future<String?> initial();

  /// Enlaces de notificaciones tocadas con la app ya abierta o en segundo plano.
  Stream<String> get opened;
}

class NoPushOpenSource implements PushOpenSource {
  @override
  Future<String?> initial() async => null;

  @override
  Stream<String> get opened => const Stream.empty();
}

final pushOpenSourceProvider =
    Provider<PushOpenSource>((ref) => NoPushOpenSource());

/// Abre la pantalla de la notificación tocada. El enlace se valida (`DeepLinks`) y solo se sigue con sesión
/// iniciada; con la sesión cerrada se ignora en vez de saltarse el inicio de sesión.
final pushOpenBinderProvider = Provider<void>((ref) {
  void open(String? raw) {
    final route = DeepLinks.resolve(raw);
    if (route == null) return;
    if (ref.read(authControllerProvider).valueOrNull == null) return;
    ref.read(routerProvider).go('/home');
    ref.read(routerProvider).push(route);
  }

  final source = ref.read(pushOpenSourceProvider);
  final sub = source.opened.listen(open);
  ref.onDispose(sub.cancel);
  // La notificación que abrió la app desde cerrada: se espera a que la sesión esté restaurada.
  source.initial().then((link) {
    if (link == null) return;
    if (ref.read(authControllerProvider).isLoading) {
      ref.listen(authControllerProvider, (_, next) {
        if (!next.isLoading) open(link);
      });
    } else {
      open(link);
    }
  });
});

final pushTokenSourceProvider =
    Provider<PushTokenSource>((ref) => NoPushTokenSource());

/// Plataforma que se envía al servidor.
final pushPlatformProvider =
    Provider<String>((ref) => Platform.isIOS ? 'IOS' : 'ANDROID');

/// Registra el token al iniciar sesión (y cuando se renueva) y lo borra al cerrarla, para que
/// el dispositivo no siga recibiendo los avisos de la cuenta anterior.
final pushRegistrationProvider = Provider<void>((ref) {
  String? registered;
  StreamSubscription<String>? refresh;

  Future<void> register(String token) async {
    try {
      await ref
          .read(notificationsRepositoryProvider)
          .registerDevice(token, ref.read(pushPlatformProvider));
      registered = token;
    } catch (_) {
      // Sin red: se reintenta en el próximo inicio de sesión o renovación.
    }
  }

  Future<void> onUser(bool loggedIn, {String? previousToken}) async {
    final source = ref.read(pushTokenSourceProvider);
    if (loggedIn) {
      final token = await source.token();
      if (token != null) await register(token);
      refresh ??= source.refreshed.listen(register);
    } else {
      final sub = refresh;
      refresh = null;
      final t = registered ?? previousToken;
      registered = null;
      if (t != null) {
        try {
          await ref.read(notificationsRepositoryProvider).removeDevice(t);
        } catch (_) {}
      }
      await sub?.cancel();
    }
  }

  ref.listen(authControllerProvider, (prev, next) {
    final was = prev?.valueOrNull != null;
    final now = next.valueOrNull != null;
    if (was != now) onUser(now);
  }, fireImmediately: true);
  ref.onDispose(() => refresh?.cancel());
});

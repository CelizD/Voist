import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../features/auth/presentation/auth_controller.dart';
import '../features/auth/presentation/login_screen.dart';
import '../features/auth/presentation/register_screen.dart';
import '../features/drafts/presentation/drafts_screen.dart';
import '../features/feed/presentation/feed_screens.dart';
import '../features/interactions/presentation/replies_screen.dart';
import '../features/interactions/presentation/saved_screen.dart';
import '../features/chats/domain/chats.dart';
import '../features/chats/presentation/chats_screens.dart';
import '../features/notifications/presentation/notification_settings_screen.dart';
import '../features/notifications/presentation/notifications_screen.dart';
import '../features/playback/presentation/history_screen.dart';
import '../features/policies/presentation/policies_screen.dart';
import '../features/posts/domain/post.dart';
import '../features/posts/presentation/publish_screen.dart';
import '../features/profile/presentation/profile_screen.dart';
import '../features/profile/presentation/voice_bio_screen.dart';
import '../features/recorder/presentation/recorder_screen.dart';
import '../features/sanctions/domain/sanctions.dart';
import '../features/sanctions/presentation/sanctions_screen.dart';
import 'shell.dart';

const _authRoutes = {'/login', '/register', '/appeal'};

/// Se pueden abrir con o sin sesión.
const _openRoutes = {'/policies'};

/// Avisa al router cuando cambia la sesión para que vuelva a evaluar la redirección.
class _SessionListenable extends ChangeNotifier {
  _SessionListenable(Ref ref) {
    ref.listen(authControllerProvider, (_, __) => notifyListeners());
  }
}

final routerProvider = Provider<GoRouter>((ref) {
  final session = _SessionListenable(ref);
  ref.onDispose(session.dispose);

  final router = GoRouter(
    initialLocation: '/splash',
    refreshListenable: session,
    redirect: (context, state) {
      final auth = ref.read(authControllerProvider);
      final loc = state.matchedLocation;
      if (auth.isLoading) return loc == '/splash' ? null : '/splash';
      final loggedIn = auth.valueOrNull != null;
      if (_openRoutes.contains(loc)) return null;
      if (!loggedIn) return _authRoutes.contains(loc) ? null : '/login';
      if (_authRoutes.contains(loc) || loc == '/splash') return '/home';
      return null;
    },
    routes: [
      GoRoute(
        path: '/splash',
        builder: (_, __) =>
            const Scaffold(body: Center(child: CircularProgressIndicator())),
      ),
      GoRoute(path: '/login', builder: (_, __) => const LoginScreen()),
      GoRoute(path: '/register', builder: (_, __) => const RegisterScreen()),
      GoRoute(path: '/policies', builder: (_, __) => const PoliciesScreen()),
      // Quien tiene la cuenta suspendida no puede iniciar sesión: apela con las credenciales que acaba de escribir.
      GoRoute(
        path: '/appeal',
        redirect: (_, state) =>
            state.extra is AppealCredentials ? null : '/login',
        builder: (_, state) =>
            SanctionsScreen(credentials: state.extra! as AppealCredentials),
      ),
      GoRoute(path: '/sanctions', builder: (_, __) => const SanctionsScreen()),
      GoRoute(
        path: '/u/:username',
        builder: (_, state) =>
            ProfileScreen(username: state.pathParameters['username']),
      ),
      // Enlaces compartidos (`https://voist.app/p/<id>`) y de avisos: llevan a la publicación y sus respuestas.
      GoRoute(
        path: '/p/:id',
        redirect: (_, state) => '/p/${state.pathParameters['id']}/replies',
      ),
      GoRoute(
        path: '/p/:id/replies',
        builder: (_, state) => state.extra is Post
            ? RepliesScreen(post: state.extra! as Post)
            : RepliesLoader(postId: state.pathParameters['id']!),
      ),
      GoRoute(path: '/saved', builder: (_, __) => const SavedScreen()),
      GoRoute(path: '/drafts', builder: (_, __) => const DraftsScreen()),
      GoRoute(
        path: '/voice-bio/:username',
        builder: (_, state) =>
            VoiceBioScreen(username: state.pathParameters['username']!),
      ),
      GoRoute(
        path: '/replies/:id',
        builder: (_, state) =>
            ThreadScreen(replyId: state.pathParameters['id']!),
      ),
      GoRoute(
          path: '/notifications/settings',
          builder: (_, __) => const NotificationSettingsScreen()),
      GoRoute(
          path: '/notifications',
          builder: (_, __) => const NotificationsScreen()),
      GoRoute(
          path: '/chats/archived',
          builder: (_, __) => const ArchivedChatsScreen()),
      GoRoute(
          path: '/chats/requests',
          builder: (_, __) => const ChatRequestsScreen()),
      GoRoute(
        path: '/chats/:id',
        builder: (_, state) => ChatScreen(
            conversationId: state.pathParameters['id']!,
            partner: state.extra is ChatPartner
                ? state.extra! as ChatPartner
                : null),
      ),
      GoRoute(path: '/history', builder: (_, __) => const HistoryScreen()),
      GoRoute(
        path: '/publish',
        builder: (_, state) => PublishScreen(args: state.extra! as PublishArgs),
      ),
      StatefulShellRoute.indexedStack(
        builder: (context, state, shell) => AppShell(shell: shell),
        branches: [
          _branch('/home', (_) => const HomeScreen()),
          _branch('/explore', (_) => const ExploreScreen()),
          _branch('/record', (_) => const RecorderScreen()),
          _branch('/chats', (_) => const ChatsScreen()),
          _branch('/profile', (_) => const ProfileScreen()),
        ],
      ),
    ],
  );
  ref.onDispose(router.dispose);
  return router;
});

StatefulShellBranch _branch(
    String path, Widget Function(BuildContext) builder) {
  return StatefulShellBranch(
    routes: [GoRoute(path: path, builder: (context, _) => builder(context))],
  );
}

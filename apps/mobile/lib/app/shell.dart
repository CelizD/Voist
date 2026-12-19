import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:go_router/go_router.dart';

import '../features/chats/presentation/chats_providers.dart';

/// Navegación principal: Inicio, Explorar, Grabar, Chats, Perfil (F01.03).
class AppShell extends ConsumerWidget {
  const AppShell({super.key, required this.shell});

  final StatefulNavigationShell shell;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.watch(chatRealtimeBinderProvider);
    final unread = ref.watch(chatUnreadProvider).valueOrNull ?? 0;
    return Scaffold(
      body: shell,
      bottomNavigationBar: NavigationBar(
        selectedIndex: shell.currentIndex,
        onDestinationSelected: (i) =>
            shell.goBranch(i, initialLocation: i == shell.currentIndex),
        destinations: [
          const NavigationDestination(
              icon: Icon(Icons.home_outlined), label: 'Inicio'),
          const NavigationDestination(
              icon: Icon(Icons.search), label: 'Explorar'),
          const NavigationDestination(icon: Icon(Icons.mic), label: 'Grabar'),
          NavigationDestination(
              icon: Badge(
                isLabelVisible: unread > 0,
                label: Text(unread > 99 ? '99+' : '$unread',
                    key: const Key('chats-badge')),
                child: const Icon(Icons.chat_bubble_outline),
              ),
              label: 'Chats'),
          const NavigationDestination(
              icon: Icon(Icons.person_outline), label: 'Perfil'),
        ],
      ),
    );
  }
}

import 'package:material_ui/material_ui.dart';
import 'package:go_router/go_router.dart';

import 'shell.dart';

final GoRouter appRouter = GoRouter(
  initialLocation: '/home',
  routes: [
    StatefulShellRoute.indexedStack(
      builder: (context, state, shell) => AppShell(shell: shell),
      branches: [
        _branch('/home', 'Inicio'),
        _branch('/explore', 'Explorar'),
        _branch('/record', 'Grabar'),
        _branch('/chats', 'Chats'),
        _branch('/profile', 'Perfil'),
      ],
    ),
  ],
);

StatefulShellBranch _branch(String path, String label) {
  return StatefulShellBranch(routes: [
    GoRoute(
      path: path,
      builder: (context, state) => Center(child: Text(label)),
    ),
  ]);
}

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../data/policies_repository_impl.dart';

/// Normas de la comunidad (F11.20): pública, se puede leer antes de crear la cuenta.
class PoliciesScreen extends ConsumerWidget {
  const PoliciesScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final p = ref.watch(communityPoliciesProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Normas de la comunidad')),
      body: p.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text('$e', key: const Key('policies-error')),
            TextButton(
                onPressed: () => ref.invalidate(communityPoliciesProvider),
                child: const Text('Reintentar')),
          ]),
        ),
        data: (d) => ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Text('Edad mínima: ${d.minAge} años',
                key: const Key('policies-minage')),
            const SizedBox(height: 12),
            for (final s in d.sections) ...[
              Text(s.title, style: Theme.of(context).textTheme.titleMedium),
              const SizedBox(height: 4),
              Text(s.body),
              const SizedBox(height: 16),
            ],
          ],
        ),
      ),
    );
  }
}

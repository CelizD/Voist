import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/network/api_client.dart';
import '../../auth/presentation/auth_controller.dart';
import '../../chats/data/chats_repository_impl.dart';
import '../../interactions/presentation/echo_button.dart';
import '../../interactions/presentation/like_button.dart';
import '../../interactions/presentation/save_button.dart';
import '../../playback/presentation/post_player.dart';
import '../../posts/domain/post.dart';
import '../data/avatar_picker.dart';
import '../data/profile_repository_impl.dart';
import '../domain/profile.dart';
import 'profile_avatar.dart';
import 'profile_providers.dart';
import 'voice_bio_player.dart';
import '../../reports/domain/reports.dart';
import '../../reports/presentation/report_sheet.dart';

/// Perfil propio (pestaña) o ajeno (`/u/:username`).
class ProfileScreen extends ConsumerWidget {
  const ProfileScreen({super.key, this.username});

  /// `null` = el usuario de la sesión.
  final String? username;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final name =
        username ?? ref.watch(authControllerProvider).valueOrNull?.username;
    if (name == null) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }
    final profile = ref.watch(profileProvider(name));
    return Scaffold(
      appBar: AppBar(
        title: Text('@$name'),
        actions: [
          if (username != null && profile.valueOrNull != null)
            IconButton(
              key: const Key('report-user'),
              tooltip: 'Denunciar a esta persona',
              onPressed: () => showReportSheet(
                  context, ReportTarget.user, profile.valueOrNull!.id),
              icon: const Icon(Icons.flag_outlined),
            ),
          if (username == null)
            IconButton(
              key: const Key('open-saved'),
              tooltip: 'Guardados',
              onPressed: () => context.push('/saved'),
              icon: const Icon(Icons.bookmark_border),
            ),
          if (username == null)
            IconButton(
              key: const Key('open-sanctions'),
              tooltip: 'Sanciones y normas',
              onPressed: () => context.push('/sanctions'),
              icon: const Icon(Icons.gavel_outlined),
            ),
          if (username == null)
            IconButton(
              key: const Key('logout'),
              tooltip: 'Cerrar sesión',
              onPressed: () =>
                  ref.read(authControllerProvider.notifier).logout(),
              icon: const Icon(Icons.logout),
            ),
        ],
      ),
      body: profile.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(e is ApiException && e.status == 404
                  ? 'Usuario no encontrado'
                  : '$e'),
              TextButton(
                onPressed: () => ref.invalidate(profileProvider(name)),
                child: const Text('Reintentar'),
              ),
            ],
          ),
        ),
        data: (p) => RefreshIndicator(
          onRefresh: () async {
            ref.invalidate(profileProvider(name));
            ref.invalidate(userPostsProvider(name));
          },
          child: ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.all(16),
            children: [
              _Header(profile: p),
              const SizedBox(height: 16),
              _Posts(username: name),
            ],
          ),
        ),
      ),
    );
  }
}

class _Header extends ConsumerWidget {
  const _Header({required this.profile});

  final Profile profile;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            if (profile.isSelf)
              InkWell(
                key: const Key('avatar-edit'),
                customBorder: const CircleBorder(),
                onTap: () => _avatarMenu(context, ref),
                child: Stack(
                  alignment: Alignment.bottomRight,
                  children: [
                    ProfileAvatar(name: profile.name, url: profile.avatarUrl),
                    const CircleAvatar(
                        radius: 11, child: Icon(Icons.edit, size: 13)),
                  ],
                ),
              )
            else
              ProfileAvatar(name: profile.name, url: profile.avatarUrl),
            const SizedBox(width: 16),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(profile.name,
                      key: const Key('profile-name'),
                      style: theme.textTheme.titleLarge),
                  Text(
                      '@${profile.username}${profile.isPrivate ? ' · privado' : ''}'),
                ],
              ),
            ),
          ],
        ),
        const SizedBox(height: 12),
        Row(
          children: [
            Text('${profile.followersCount} seguidores',
                key: const Key('followers')),
            const SizedBox(width: 16),
            Text('${profile.followingCount} seguidos',
                key: const Key('following')),
          ],
        ),
        if (profile.bio != null && profile.bio!.isNotEmpty) ...[
          const SizedBox(height: 8),
          Text(profile.bio!),
        ],
        if (profile.voiceBio != null) ...[
          const SizedBox(height: 12),
          VoiceBioPlayer(profile: profile),
        ],
        if (profile.isSelf) ...[
          const SizedBox(height: 8),
          Row(
            children: [
              TextButton.icon(
                key: const Key('voice-bio-record'),
                onPressed: () => context.push('/voice-bio/${profile.username}'),
                icon: const Icon(Icons.mic_none),
                label: Text(profile.hasVoiceBio
                    ? 'Regrabar bio de voz'
                    : 'Añadir bio de voz'),
              ),
              if (profile.hasVoiceBio)
                IconButton(
                  key: const Key('voice-bio-remove'),
                  tooltip: 'Quitar bio de voz',
                  onPressed: () => _removeVoiceBio(context, ref),
                  icon: const Icon(Icons.delete_outline),
                ),
            ],
          ),
        ],
        const SizedBox(height: 12),
        if (profile.isSelf)
          OutlinedButton(
            key: const Key('edit-profile'),
            onPressed: () => _edit(context, ref),
            child: const Text('Editar perfil'),
          )
        else ...[
          _FollowButton(profile: profile),
          const SizedBox(height: 8),
          _MessageButton(profile: profile),
        ],
      ],
    );
  }

  Future<void> _avatarMenu(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.of(context);
    void toast(String t) {
      messenger
        ..hideCurrentSnackBar() // el aviso nuevo no espera en cola tras «Subiendo foto…»
        ..showSnackBar(SnackBar(content: Text(t)));
    }

    final choice = await showModalBottomSheet<String>(
      context: context,
      builder: (_) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              key: const Key('avatar-choose'),
              leading: const Icon(Icons.photo_library_outlined),
              title: const Text('Elegir foto'),
              onTap: () => Navigator.pop(context, 'choose'),
            ),
            if (profile.hasAvatar)
              ListTile(
                key: const Key('avatar-remove'),
                leading: const Icon(Icons.delete_outline),
                title: const Text('Quitar foto'),
                onTap: () => Navigator.pop(context, 'remove'),
              ),
          ],
        ),
      ),
    );
    if (choice == null || !context.mounted) return;
    final repo = ref.read(profileRepositoryProvider);
    try {
      if (choice == 'remove') {
        await repo.removeAvatar();
      } else {
        final picked = await ref.read(avatarPickerProvider).pick();
        if (picked == null) return;
        if (picked.sizeBytes > avatarMaxBytes) {
          toast('La foto no puede pasar de 2 MB');
          return;
        }
        toast('Subiendo foto…');
        await repo.uploadAvatar(picked.file, picked.contentType);
      }
      ref.invalidate(profileProvider(profile.username));
    } catch (e) {
      toast(toApiException(e).message);
    }
  }

  Future<void> _removeVoiceBio(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(profileRepositoryProvider).setVoiceBio(null);
      ref.invalidate(profileProvider(profile.username));
    } catch (e) {
      messenger
          .showSnackBar(SnackBar(content: Text(toApiException(e).message)));
    }
  }

  Future<void> _edit(BuildContext context, WidgetRef ref) async {
    final result = await showDialog<_ProfileEdit>(
      context: context,
      builder: (_) => _EditProfileDialog(profile: profile),
    );
    if (result == null) {
      return;
    }
    try {
      await ref.read(profileRepositoryProvider).updateMe(
            displayName: result.displayName,
            bio: result.bio,
            isPrivate: result.isPrivate,
          );
      ref.invalidate(profileProvider(profile.username));
    } on ApiException catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(e.message)));
      }
    }
  }
}

class _ProfileEdit {
  const _ProfileEdit(this.displayName, this.bio, this.isPrivate);

  final String displayName;
  final String bio;
  final bool isPrivate;
}

/// El diálogo es dueño de sus controladores y los libera con su propio ciclo de vida
/// (no al cerrarse la ruta, cuando la animación de salida aún los usa).
class _EditProfileDialog extends StatefulWidget {
  const _EditProfileDialog({required this.profile});

  final Profile profile;

  @override
  State<_EditProfileDialog> createState() => _EditProfileDialogState();
}

class _EditProfileDialogState extends State<_EditProfileDialog> {
  late final TextEditingController _name =
      TextEditingController(text: widget.profile.displayName ?? '');
  late final TextEditingController _bio =
      TextEditingController(text: widget.profile.bio ?? '');
  late bool _isPrivate = widget.profile.isPrivate;

  @override
  void dispose() {
    _name.dispose();
    _bio.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Editar perfil'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          TextField(
            key: const Key('edit-name'),
            controller: _name,
            maxLength: 50,
            decoration: const InputDecoration(labelText: 'Nombre'),
          ),
          TextField(
            key: const Key('edit-bio'),
            controller: _bio,
            maxLength: 300,
            maxLines: 3,
            decoration: const InputDecoration(labelText: 'Biografía'),
          ),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            value: _isPrivate,
            onChanged: (v) => setState(() => _isPrivate = v),
            title: const Text('Cuenta privada'),
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('Cancelar'),
        ),
        FilledButton(
          key: const Key('edit-save'),
          onPressed: () => Navigator.pop(
            context,
            _ProfileEdit(_name.text, _bio.text, _isPrivate),
          ),
          child: const Text('Guardar'),
        ),
      ],
    );
  }
}

class _FollowButton extends ConsumerStatefulWidget {
  const _FollowButton({required this.profile});

  final Profile profile;

  @override
  ConsumerState<_FollowButton> createState() => _FollowButtonState();
}

class _FollowButtonState extends ConsumerState<_FollowButton> {
  bool _busy = false;

  Future<void> _toggle() async {
    final p = widget.profile;
    setState(() => _busy = true);
    try {
      final repo = ref.read(profileRepositoryProvider);
      if (p.following || p.requested) {
        await repo.unfollow(p.username);
      } else {
        await repo.follow(p.username);
      }
      ref.invalidate(profileProvider(p.username));
      ref.invalidate(userPostsProvider(p.username));
    } on ApiException catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(e.message)));
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.profile;
    final label =
        p.following ? 'Siguiendo' : (p.requested ? 'Solicitado' : 'Seguir');
    final child = _busy ? const Text('…') : Text(label);
    return SizedBox(
      width: double.infinity,
      child: (p.following || p.requested)
          ? OutlinedButton(
              key: const Key('follow'),
              onPressed: _busy ? null : _toggle,
              child: child)
          : FilledButton(
              key: const Key('follow'),
              onPressed: _busy ? null : _toggle,
              child: child),
    );
  }
}

/// Abre (o crea) el chat de voz con esta persona.
class _MessageButton extends ConsumerStatefulWidget {
  const _MessageButton({required this.profile});

  final Profile profile;

  @override
  ConsumerState<_MessageButton> createState() => _MessageButtonState();
}

class _MessageButtonState extends ConsumerState<_MessageButton> {
  bool _busy = false;

  Future<void> _open() async {
    setState(() => _busy = true);
    try {
      final c =
          await ref.read(chatsRepositoryProvider).open(widget.profile.username);
      if (mounted) await context.push('/chats/${c.id}', extra: c.partner);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
          ..hideCurrentSnackBar()
          ..showSnackBar(SnackBar(content: Text(toApiException(e).message)));
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => SizedBox(
        width: double.infinity,
        child: OutlinedButton.icon(
          key: const Key('message-user'),
          onPressed: _busy ? null : _open,
          icon: const Icon(Icons.chat_bubble_outline),
          label: const Text('Enviar mensaje de voz'),
        ),
      );
}

class _Posts extends ConsumerWidget {
  const _Posts({required this.username});

  final String username;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final posts = ref.watch(userPostsProvider(username));
    return posts.when(
      loading: () => const Padding(
          padding: EdgeInsets.all(24),
          child: Center(child: CircularProgressIndicator())),
      error: (e, _) => Text('$e'),
      data: (page) {
        if (page.items.isEmpty) {
          return const Padding(
            padding: EdgeInsets.all(24),
            child: Center(
                child:
                    Text('Todavía no hay publicaciones', key: Key('no-posts'))),
          );
        }
        return Column(
          children: [
            for (final p in page.items) PostTile(post: p, queue: page.items),
            if (page.nextCursor != null)
              TextButton(
                key: const Key('load-more'),
                onPressed: () =>
                    ref.read(userPostsProvider(username).notifier).loadMore(),
                child: const Text('Cargar más'),
              ),
          ],
        );
      },
    );
  }
}

/// Tarjeta del original dentro de un Echo: sin audio; toca para abrir la publicación original.
class _EchoCard extends StatelessWidget {
  const _EchoCard({required this.origin, required this.id});

  final EchoOrigin origin;
  final String id;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final who = origin.authorUsername == null
        ? null
        : ((origin.authorName?.isNotEmpty ?? false)
            ? origin.authorName!
            : '@${origin.authorUsername}');
    return Padding(
      padding: const EdgeInsets.only(bottom: 4),
      child: InkWell(
        key: Key('echo-card-$id'),
        onTap: origin.unavailable
            ? null
            : () => context.push('/p/${origin.id}/replies'),
        child: Container(
          padding: const EdgeInsets.all(8),
          decoration: BoxDecoration(
            border: Border.all(color: theme.colorScheme.outlineVariant),
            borderRadius: BorderRadius.circular(8),
          ),
          child: Row(children: [
            const Icon(Icons.repeat, size: 16),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                origin.unavailable
                    ? 'La publicación original ya no está disponible'
                    : [
                        'Echo de $who',
                        if (origin.title?.isNotEmpty ?? false)
                          '«${origin.title}»',
                        if (origin.oneListen) 'OneListen',
                      ].join(' · '),
                style: theme.textTheme.bodySmall,
              ),
            ),
          ]),
        ),
      ),
    );
  }
}

class PostTile extends StatelessWidget {
  const PostTile(
      {super.key, required this.post, this.showAuthor = false, this.queue});

  final Post post;

  /// En los feeds se muestra quién publicó (toca para abrir su perfil).
  final bool showAuthor;

  /// Lista de la que sale esta publicación (cola de reproducción).
  final List<Post>? queue;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (showAuthor)
              InkWell(
                key: Key('author-${post.id}'),
                onTap: () => context.push('/u/${post.authorUsername}'),
                child: Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: Text(
                    '${post.authorLabel} · @${post.authorUsername}',
                    style: theme.textTheme.labelLarge,
                  ),
                ),
              ),
            Row(
              children: [
                if (post.pinned)
                  const Padding(
                      padding: EdgeInsets.only(right: 6),
                      child: Icon(Icons.push_pin, size: 16)),
                Expanded(
                  child: Text(
                    (post.title?.isNotEmpty ?? false)
                        ? post.title!
                        : 'Sin título',
                    style: theme.textTheme.titleMedium,
                  ),
                ),
                Text(formatDuration(post.duration)),
              ],
            ),
            if (post.echoOf != null)
              _EchoCard(origin: post.echoOf!, id: post.id),
            const SizedBox(height: 8),
            PostPlayer(post: post, queue: queue),
            const SizedBox(height: 4),
            Text(
              [
                if (post.oneListen) 'OneListen',
                audienceLabels[post.audience] ?? post.audience,
                if (post.category != null) post.category!,
              ].join(' · '),
              style: theme.textTheme.bodySmall,
            ),
            Row(
              children: [
                LikeButton(post: post),
                SaveButton(post: post),
                EchoButton(post: post),
                TextButton.icon(
                  key: Key('replies-${post.id}'),
                  onPressed: () =>
                      context.push('/p/${post.id}/replies', extra: post),
                  icon: const Icon(Icons.mic_none),
                  label: Text('${post.replies}'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

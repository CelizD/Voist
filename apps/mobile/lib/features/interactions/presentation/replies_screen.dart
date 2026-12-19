import 'dart:async';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/network/api_client.dart';
import '../../../shared/waveform_view.dart';
import '../../auth/presentation/auth_controller.dart';
import '../../playback/data/audio_engine.dart';
import '../../playback/presentation/player_controller.dart'
    show activePostProvider;
import '../../posts/data/posts_repository_impl.dart';
import '../../posts/data/upload_service.dart';
import '../../posts/domain/post.dart';
import '../../recorder/data/recorder_service.dart';
import '../data/interactions_repository_impl.dart';
import '../domain/interactions.dart';
import '../../reports/domain/reports.dart';
import '../../reports/presentation/report_sheet.dart';

/// Máximo de una respuesta de voz (el servidor lo vuelve a validar).
const maxReply = Duration(seconds: 120);

/// Orden de las respuestas de una publicación: `true` = más gustadas primero.
final repliesTopProvider =
    StateProvider.autoDispose.family<bool, String>((ref, postId) => false);

final repliesProvider = AsyncNotifierProvider.autoDispose
    .family<RepliesController, ReplyPage, String>(
  RepliesController.new,
);

class RepliesController
    extends AutoDisposeFamilyAsyncNotifier<ReplyPage, String> {
  @override
  Future<ReplyPage> build(String arg) => ref
      .watch(interactionsRepositoryProvider)
      .replies(arg, top: ref.watch(repliesTopProvider(arg)));

  Future<void> loadMore() async {
    final cur = state.valueOrNull;
    if (cur == null || cur.nextCursor == null) return;
    final next = await ref.read(interactionsRepositoryProvider).replies(arg,
        cursor: cur.nextCursor, top: ref.read(repliesTopProvider(arg)));
    final seen = cur.items.map((r) => r.id).toSet();
    state = AsyncData(ReplyPage(
        [...cur.items, ...next.items.where((r) => !seen.contains(r.id))],
        next.nextCursor));
  }

  Future<void> delete(Reply r) async {
    await ref.read(interactionsRepositoryProvider).deleteReply(r.id);
    final cur = state.valueOrNull;
    if (cur != null) {
      state = AsyncData(ReplyPage(
          cur.items.where((x) => x.id != r.id).toList(), cur.nextCursor));
    }
  }
}

/// Abre las respuestas de una publicación a partir de su id (p. ej. desde un aviso).
final postByIdProvider = FutureProvider.autoDispose.family<Post, String>(
    (ref, id) => ref.watch(postsRepositoryProvider).get(id));

class RepliesLoader extends ConsumerWidget {
  const RepliesLoader({super.key, required this.postId});

  final String postId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final p = ref.watch(postByIdProvider(postId));
    return p.when(
      data: (post) => RepliesScreen(post: post),
      loading: () => Scaffold(
          appBar: AppBar(),
          body: const Center(child: CircularProgressIndicator())),
      error: (e, _) => Scaffold(
        appBar: AppBar(),
        body: Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text(
                e is ApiException && e.status == 404
                    ? 'Esta publicación ya no está disponible'
                    : '$e',
                key: const Key('post-error')),
            TextButton(
                key: const Key('post-retry'),
                onPressed: () => ref.invalidate(postByIdProvider(postId)),
                child: const Text('Reintentar')),
          ]),
        ),
      ),
    );
  }
}

final replyContextProvider = FutureProvider.autoDispose
    .family<ReplyContext, String>((ref, id) =>
        ref.watch(interactionsRepositoryProvider).replyContext(id));

/// Una respuesta con su hilo abierto, a la que se llega desde un aviso: muestra a quién contestaba
/// y permite saltar a la publicación.
class ThreadScreen extends ConsumerWidget {
  const ThreadScreen({super.key, required this.replyId});

  final String replyId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final ctx = ref.watch(replyContextProvider(replyId));
    final me = ref.watch(authControllerProvider).valueOrNull;
    return Scaffold(
      appBar: AppBar(title: const Text('Respuesta')),
      body: ctx.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text(
                e is ApiException && e.status == 404
                    ? 'Esta respuesta ya no está disponible'
                    : toApiException(e).message,
                key: const Key('thread-screen-error')),
            TextButton(
                key: const Key('thread-screen-retry'),
                onPressed: () => ref.invalidate(replyContextProvider(replyId)),
                child: const Text('Reintentar')),
          ]),
        ),
        data: (c) {
          bool canDelete(Reply x) =>
              me != null && (me.id == x.authorId || me.id == c.postAuthorId);
          return ListView(
            padding: const EdgeInsets.all(8),
            children: [
              TextButton.icon(
                key: const Key('thread-open-post'),
                onPressed: () => context.push('/p/${c.postId}/replies'),
                icon: const Icon(Icons.mic),
                label: Text(
                    'Ver todas las respuestas${c.postTitle?.isNotEmpty == true ? ' a «${c.postTitle}»' : ''}'),
              ),
              if (c.parent != null) ...[
                Text('En respuesta a',
                    style: Theme.of(context).textTheme.labelMedium),
                ReplyTile(
                  key: ValueKey('parent-${c.parent!.id}'),
                  reply: c.parent!,
                  canDelete: false,
                  onDelete: () {},
                ),
              ],
              ReplyTile(
                key: ValueKey(c.reply.id),
                reply: c.reply,
                initiallyExpanded: c.reply.replies > 0,
                canDelete: canDelete(c.reply),
                canDeleteReply: canDelete,
                onDelete: () async {
                  try {
                    await ref
                        .read(interactionsRepositoryProvider)
                        .deleteReply(c.reply.id);
                    if (context.mounted) context.pop();
                  } catch (e) {
                    if (context.mounted) {
                      ScaffoldMessenger.of(context)
                        ..hideCurrentSnackBar()
                        ..showSnackBar(
                            SnackBar(content: Text(toApiException(e).message)));
                    }
                  }
                },
              ),
            ],
          );
        },
      ),
    );
  }
}

class RepliesScreen extends ConsumerWidget {
  const RepliesScreen({super.key, required this.post});

  final Post post;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final replies = ref.watch(repliesProvider(post.id));
    final top = ref.watch(repliesTopProvider(post.id));
    return Scaffold(
      appBar: AppBar(
          title: Text(
              'Respuestas a ${post.title?.isNotEmpty == true ? post.title! : '@${post.authorUsername}'}')),
      floatingActionButton: !post.canReply
          ? null
          : FloatingActionButton.extended(
              key: const Key('reply-fab'),
              icon: const Icon(Icons.mic),
              label: const Text('Responder'),
              onPressed: () async {
                final sent = await showModalBottomSheet<bool>(
                  context: context,
                  isScrollControlled: true,
                  builder: (_) => ReplyComposer(postId: post.id),
                );
                if (sent == true) ref.invalidate(repliesProvider(post.id));
              },
            ),
      body: replies.when(
        skipLoadingOnReload: true, // refrescar no cierra los hilos desplegados
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text('$e', key: const Key('replies-error')),
            TextButton(
                onPressed: () => ref.invalidate(repliesProvider(post.id)),
                child: const Text('Reintentar')),
          ]),
        ),
        data: (page) {
          if (page.items.isEmpty) {
            return const Center(
                child: Text('Sé la primera voz en responder',
                    key: Key('no-replies')));
          }
          final me = ref.watch(authControllerProvider).valueOrNull;
          bool canDeleteReply(Reply x) =>
              me != null &&
              (me.id == x.authorId || me.username == post.authorUsername);
          return ListView(
            padding: const EdgeInsets.fromLTRB(8, 8, 8, 88),
            children: [
              Row(children: [
                ChoiceChip(
                  key: const Key('sort-oldest'),
                  label: const Text('Cronológico'),
                  selected: !top,
                  onSelected: (_) => ref
                      .read(repliesTopProvider(post.id).notifier)
                      .state = false,
                ),
                const SizedBox(width: 8),
                ChoiceChip(
                  key: const Key('sort-top'),
                  label: const Text('Más gustadas'),
                  selected: top,
                  onSelected: (_) => ref
                      .read(repliesTopProvider(post.id).notifier)
                      .state = true,
                ),
              ]),
              for (final r in page.items)
                ReplyTile(
                  key: ValueKey(r.id),
                  reply: r,
                  // La autora de la respuesta o el autor del hilo pueden borrarla.
                  canDelete: canDeleteReply(r),
                  canDeleteReply: canDeleteReply,
                  onChanged: () => ref.invalidate(repliesProvider(post.id)),
                  onDelete: () async {
                    try {
                      await ref
                          .read(repliesProvider(post.id).notifier)
                          .delete(r);
                    } catch (e) {
                      if (context.mounted) {
                        ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(content: Text(toApiException(e).message)));
                      }
                    }
                  },
                ),
              if (page.nextCursor != null)
                TextButton(
                  key: const Key('replies-more'),
                  onPressed: () =>
                      ref.read(repliesProvider(post.id).notifier).loadMore(),
                  child: const Text('Cargar más'),
                ),
            ],
          );
        },
      ),
    );
  }
}

/// Una respuesta: autora, me gusta, responder, hilo desplegable y un [VoiceClip] que pide la URL
/// firmada al tocar. Los hilos se anidan: cada respuesta puede tener el suyo (el servidor limita la profundidad).
class ReplyTile extends ConsumerStatefulWidget {
  const ReplyTile({
    super.key,
    required this.reply,
    required this.canDelete,
    required this.onDelete,
    this.canDeleteReply,
    this.onChanged,
    this.initiallyExpanded = false,
  });

  final Reply reply;
  final bool canDelete;
  final VoidCallback onDelete;

  /// Quién puede borrar las respuestas del hilo (la autora o el autor de la publicación).
  final bool Function(Reply)? canDeleteReply;

  /// El hilo cambió (nueva respuesta o borrada): la lista principal se refresca.
  final VoidCallback? onChanged;

  /// Abre el hilo al mostrarse (al llegar desde un aviso).
  final bool initiallyExpanded;

  @override
  ConsumerState<ReplyTile> createState() => _ReplyTileState();
}

class _ReplyTileState extends ConsumerState<ReplyTile> {
  late bool _liked = widget.reply.liked;
  late int _likes = widget.reply.likes;
  late int _replies = widget.reply.replies;
  bool _busy = false;
  late bool _expanded = widget.initiallyExpanded;
  bool _loadingThread = false;
  String? _threadError;
  List<Reply> _thread = const [];
  String? _nextCursor;

  Reply get r => widget.reply;

  Future<void> _toggleLike() async {
    if (_busy) return;
    final was = _liked;
    final wasCount = _likes;
    setState(() {
      _busy = true;
      _liked = !was;
      _likes = wasCount + (was ? -1 : 1);
    });
    try {
      final repo = ref.read(interactionsRepositoryProvider);
      final total =
          was ? await repo.unlikeReply(r.id) : await repo.likeReply(r.id);
      if (mounted) setState(() => _likes = total);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _liked = was;
        _likes = wasCount;
      });
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(toApiException(e).message)));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  void initState() {
    super.initState();
    if (_expanded) _loadThread();
  }

  /// Primera página del hilo (o recarga); con [more], la siguiente.
  Future<void> _loadThread({bool more = false}) async {
    setState(() {
      _loadingThread = true;
      _threadError = null;
    });
    try {
      final page = await ref
          .read(interactionsRepositoryProvider)
          .thread(r.id, cursor: more ? _nextCursor : null);
      if (mounted) {
        setState(() {
          if (more) {
            final seen = _thread.map((x) => x.id).toSet();
            _thread = [
              ..._thread,
              ...page.items.where((x) => !seen.contains(x.id))
            ];
          } else {
            _thread = page.items;
            _replies = page.items.length;
          }
          _nextCursor = page.nextCursor;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _threadError = toApiException(e).message);
    } finally {
      if (mounted) setState(() => _loadingThread = false);
    }
  }

  Future<void> _toggleThread() async {
    setState(() => _expanded = !_expanded);
    if (_expanded) await _loadThread();
  }

  Future<void> _reply() async {
    final sent = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (_) => VoiceComposer(
        purpose: 'REPLY',
        max: maxReply,
        hint: 'Toca para grabar tu respuesta (máx. 2 min)',
        submit: (assetId) async {
          await ref
              .read(interactionsRepositoryProvider)
              .createThreadReply(r.id, assetId);
        },
      ),
    );
    if (sent != true || !mounted) return;
    setState(() => _expanded = true);
    await _loadThread();
    widget.onChanged?.call();
  }

  Future<void> _deleteChild(Reply c) async {
    try {
      await ref.read(interactionsRepositoryProvider).deleteReply(c.id);
      await _loadThread();
      widget.onChanged?.call();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
          ..hideCurrentSnackBar()
          ..showSnackBar(SnackBar(content: Text(toApiException(e).message)));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Card(
      // Sangría por nivel, con tope para que el hilo siga cabiendo en pantalla.
      margin: r.depth == 0
          ? null
          : EdgeInsets.only(left: r.depth <= 2 ? 16 : 4, top: 4, bottom: 4),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(children: [
              Expanded(
                  child: Text('${r.authorName} · @${r.authorUsername}',
                      style: theme.textTheme.labelLarge)),
              if (ref.watch(authControllerProvider).valueOrNull?.id
                  case final me? when me != r.authorId)
                ReportButton(
                    key: Key('reply-report-${r.id}'),
                    type: ReportTarget.reply,
                    targetId: r.id,
                    size: 20),
              if (widget.canDelete)
                IconButton(
                  key: Key('reply-delete-${r.id}'),
                  tooltip: 'Borrar respuesta',
                  icon: const Icon(Icons.delete_outline),
                  onPressed: widget.onDelete,
                ),
            ]),
            VoiceClip(
              tag: 'reply:${r.id}',
              playKey: Key('reply-play-${r.id}'),
              errorKey: Key('reply-error-${r.id}'),
              waveform: r.waveform,
              duration: r.duration,
              loadUrl: () =>
                  ref.read(interactionsRepositoryProvider).replyUrl(r.id),
            ),
            Row(children: [
              TextButton.icon(
                key: Key('reply-like-${r.id}'),
                onPressed: _toggleLike,
                icon: Icon(_liked ? Icons.favorite : Icons.favorite_border,
                    size: 18, color: _liked ? theme.colorScheme.error : null),
                label: Text('$_likes', key: Key('reply-like-count-${r.id}')),
              ),
              TextButton.icon(
                key: Key('reply-answer-${r.id}'),
                onPressed: _reply,
                icon: const Icon(Icons.reply, size: 18),
                label: const Text('Responder'),
              ),
              if (_replies > 0)
                TextButton(
                  key: Key('reply-thread-${r.id}'),
                  onPressed: _toggleThread,
                  child: Text(_expanded
                      ? 'Ocultar respuestas'
                      : (_replies == 1
                          ? '1 respuesta'
                          : '$_replies respuestas')),
                ),
            ]),
            if (_expanded) ...[
              if (_loadingThread)
                const Padding(
                    padding: EdgeInsets.all(8),
                    child: Center(
                        child: CircularProgressIndicator(strokeWidth: 2))),
              if (_threadError != null)
                Row(children: [
                  Expanded(
                      child: Text(_threadError!,
                          key: Key('thread-error-${r.id}'),
                          style: TextStyle(color: theme.colorScheme.error))),
                  TextButton(
                      key: Key('thread-retry-${r.id}'),
                      onPressed: _loadThread,
                      child: const Text('Reintentar')),
                ]),
              for (final c in _thread)
                ReplyTile(
                  key: ValueKey(c.id),
                  reply: c,
                  canDelete: widget.canDeleteReply?.call(c) ?? false,
                  onDelete: () => _deleteChild(c),
                  onChanged: widget.onChanged,
                ),
              if (_nextCursor != null && !_loadingThread)
                TextButton(
                    key: Key('thread-more-${r.id}'),
                    onPressed: () => _loadThread(more: true),
                    child: const Text('Ver más respuestas')),
            ],
          ],
        ),
      ),
    );
  }
}

/// Reproductor corto de un audio: la URL firmada se pide al tocar play (nunca se precarga) y se
/// descarta al terminar, porque puede caducar. Pausa lo demás al empezar.
class VoiceClip extends ConsumerStatefulWidget {
  const VoiceClip({
    super.key,
    required this.tag,
    required this.playKey,
    required this.errorKey,
    required this.waveform,
    required this.duration,
    required this.loadUrl,
    this.autoStart = false,
    this.onCompleted,
  });

  /// Empieza a sonar solo (reproducción consecutiva en chats).
  final bool autoStart;

  /// Se llama cuando el audio termina de sonar.
  final VoidCallback? onCompleted;
  final String tag;
  final Key playKey;
  final Key errorKey;
  final List<int> waveform;
  final Duration duration;
  final Future<String> Function() loadUrl;

  @override
  ConsumerState<VoiceClip> createState() => _VoiceClipState();
}

class _VoiceClipState extends ConsumerState<VoiceClip> {
  AudioEngine? _engine;
  StreamSubscription<Duration>? _pos;
  StreamSubscription<void>? _done;
  bool _playing = false;
  bool _loading = false;
  Duration _position = Duration.zero;
  String? _error;

  String get _tag => widget.tag;

  @override
  void initState() {
    super.initState();
    if (widget.autoStart) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && !_playing) _toggle();
      });
    }
  }

  @override
  void didUpdateWidget(VoiceClip old) {
    super.didUpdateWidget(old);
    if (widget.autoStart && !old.autoStart && !_playing) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && !_playing) _toggle();
      });
    }
  }

  Future<void> _toggle() async {
    if (_loading) return;
    if (_playing) {
      await _engine?.pause();
      setState(() => _playing = false);
      return;
    }
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      if (_engine == null) {
        final url = await widget.loadUrl();
        final e = ref.read(audioEngineFactoryProvider)();
        _engine = e;
        _pos = e.position.listen((p) {
          if (mounted) setState(() => _position = p);
        });
        _done = e.completed.listen((_) {
          if (mounted) {
            setState(() {
              _playing = false;
              _position = Duration.zero;
            });
          }
          // Al terminar, la URL puede haber caducado: la próxima vez se pide otra.
          _disposeEngine();
          widget.onCompleted?.call();
        });
        await e.load(url);
      }
      ref.read(activePostProvider.notifier).state = _tag; // pausa lo demás
      await _engine!.play();
      if (mounted) setState(() => _playing = true);
    } catch (e) {
      _disposeEngine();
      if (mounted) setState(() => _error = toApiException(e).message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _disposeEngine() {
    _pos?.cancel();
    _done?.cancel();
    final e = _engine;
    _engine = null;
    if (e != null) unawaited(e.dispose());
  }

  @override
  void dispose() {
    _disposeEngine();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    ref.listen<String?>(activePostProvider, (_, id) {
      if (id != _tag && _playing) {
        _engine?.pause();
        setState(() => _playing = false);
      }
    });
    final total = widget.duration.inMilliseconds;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(children: [
          _loading
              ? const SizedBox(
                  width: 48,
                  height: 48,
                  child: Padding(
                      padding: EdgeInsets.all(12),
                      child: CircularProgressIndicator(strokeWidth: 2)))
              : IconButton(
                  key: widget.playKey,
                  iconSize: 36,
                  icon: Icon(_playing
                      ? Icons.pause_circle_filled
                      : Icons.play_circle_filled),
                  onPressed: _toggle,
                ),
          Expanded(
            child: WaveformView(
              values: widget.waveform,
              height: 32,
              progress: total == 0
                  ? 0
                  : (_position.inMilliseconds / total).clamp(0.0, 1.0),
            ),
          ),
          const SizedBox(width: 8),
          Text(formatDuration(widget.duration)),
        ]),
        if (_error != null)
          Text(_error!,
              key: widget.errorKey,
              style: TextStyle(color: Theme.of(context).colorScheme.error)),
      ],
    );
  }
}

enum _Stage { idle, recording, recorded, sending }

/// Grabadora de la respuesta a una publicación (máx. 2 min, propósito REPLY).
class ReplyComposer extends ConsumerWidget {
  const ReplyComposer({super.key, required this.postId});

  final String postId;

  @override
  Widget build(BuildContext context, WidgetRef ref) => VoiceComposer(
        purpose: 'REPLY',
        max: maxReply,
        hint: 'Toca para grabar tu respuesta (máx. 2 min)',
        submit: (assetId) async {
          await ref
              .read(interactionsRepositoryProvider)
              .createReply(postId, assetId);
        },
      );
}

/// Grabadora en hoja inferior: graba, sube con el [purpose] y llama a [submit] con el audio.
/// Si enviar falla, el audio ya subido se conserva y el reintento no lo vuelve a subir.
/// Cierra la hoja con `true` al enviar.
class VoiceComposer extends ConsumerStatefulWidget {
  const VoiceComposer({
    super.key,
    required this.purpose,
    required this.max,
    required this.hint,
    required this.submit,
    this.onRecording,
  });

  /// Avisa cuando empieza (`true`) o termina (`false`) la grabación; el chat lo usa para el «grabando…».
  final void Function(bool recording)? onRecording;
  final String purpose;
  final Duration max;
  final String hint;
  final Future<void> Function(String assetId) submit;

  @override
  ConsumerState<VoiceComposer> createState() => _VoiceComposerState();
}

class _VoiceComposerState extends ConsumerState<VoiceComposer> {
  _Stage _stage = _Stage.idle;
  Duration _elapsed = Duration.zero;
  Timer? _timer;
  String? _path;
  String? _assetId;
  String? _error;

  RecorderService get _rec => ref.read(recorderServiceProvider);

  Future<void> _start() async {
    try {
      if (!await _rec.ensurePermission()) {
        setState(
            () => _error = 'Necesitamos permiso del micrófono para grabar.');
        return;
      }
      final path = await ref.read(recordingPathProvider)();
      await _rec.start(path);
      widget.onRecording?.call(true);
      setState(() {
        _stage = _Stage.recording;
        _elapsed = Duration.zero;
        _path = path;
        _assetId = null;
        _error = null;
      });
      _timer = Timer.periodic(const Duration(milliseconds: 100), (_) {
        final next = _elapsed + const Duration(milliseconds: 100);
        if (next >= widget.max) {
          _stop();
        } else {
          setState(() => _elapsed = next);
        }
      });
    } catch (e) {
      setState(() => _error = 'No se pudo iniciar la grabación: $e');
    }
  }

  Future<void> _stop() async {
    _timer?.cancel();
    widget.onRecording?.call(false);
    final p = await _rec.stop();
    if (!mounted) return;
    setState(() {
      _path = p ?? _path;
      _stage = _Stage.recorded;
    });
  }

  Future<void> _send() async {
    setState(() {
      _stage = _Stage.sending;
      _error = null;
    });
    try {
      _assetId ??= (await ref
              .read(uploadServiceProvider)
              .upload(File(_path!), purpose: widget.purpose))
          .assetId;
      await widget.submit(_assetId!);
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) {
        setState(() {
          _stage = _Stage.recorded;
          _error = toApiException(e).message;
        });
      }
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    if (_stage == _Stage.recording) {
      widget.onRecording?.call(false);
      unawaited(_rec.cancel());
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: EdgeInsets.fromLTRB(
          24, 24, 24, 24 + MediaQuery.of(context).viewInsets.bottom),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(formatDuration(_elapsed),
              key: const Key('reply-timer'),
              style: theme.textTheme.displaySmall),
          const SizedBox(height: 8),
          Text(
              switch (_stage) {
                _Stage.idle => widget.hint,
                _Stage.recording => 'Grabando…',
                _Stage.recorded => 'Lista para enviar',
                _Stage.sending => 'Enviando…',
              },
              key: const Key('reply-status')),
          if (_error != null) ...[
            const SizedBox(height: 8),
            Text(_error!,
                key: const Key('reply-composer-error'),
                style: TextStyle(color: theme.colorScheme.error)),
          ],
          const SizedBox(height: 16),
          switch (_stage) {
            _Stage.idle => FilledButton.icon(
                key: const Key('reply-record'),
                onPressed: _start,
                icon: const Icon(Icons.mic),
                label: const Text('Grabar')),
            _Stage.recording => FilledButton.icon(
                key: const Key('reply-stop'),
                onPressed: _stop,
                icon: const Icon(Icons.stop),
                label: const Text('Terminar')),
            _Stage.recorded =>
              Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                OutlinedButton(
                    key: const Key('reply-redo'),
                    onPressed: _start,
                    child: const Text('Repetir')),
                const SizedBox(width: 12),
                FilledButton(
                    key: const Key('reply-send'),
                    onPressed: _send,
                    child: const Text('Enviar')),
              ]),
            _Stage.sending => const CircularProgressIndicator(),
          },
        ],
      ),
    );
  }
}

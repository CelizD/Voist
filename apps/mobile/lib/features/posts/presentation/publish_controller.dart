import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../drafts/domain/draft.dart';
import '../data/posts_repository_impl.dart';
import '../data/upload_service.dart';

enum PublishStage { idle, uploading, processing, publishing, done, error }

class PublishState {
  const PublishState({
    this.stage = PublishStage.idle,
    this.progress = 0,
    this.assetId,
    this.error,
  });

  final PublishStage stage;
  final double progress;

  /// Audio ya subido y procesado: si publicar falla, el reintento no vuelve a subirlo.
  final String? assetId;
  final String? error;

  bool get busy =>
      stage == PublishStage.uploading ||
      stage == PublishStage.processing ||
      stage == PublishStage.publishing;
}

class PublishRequest {
  const PublishRequest({
    required this.path,
    this.title,
    this.description,
    this.category,
    this.audience = 'PUBLIC',
    this.oneListen = false,
    this.replyPolicy = 'EVERYONE',
    this.trim,
  });

  final String path;
  final String? title;
  final String? description;
  final String? category;
  final String audience;
  final bool oneListen;
  final String replyPolicy;
  final TrimRange? trim;
}

final publishControllerProvider =
    NotifierProvider.autoDispose<PublishController, PublishState>(
        PublishController.new);

class PublishController extends AutoDisposeNotifier<PublishState> {
  @override
  PublishState build() => const PublishState();

  Future<void> publish(PublishRequest r) async {
    if (state.busy) return;
    try {
      var assetId = state.assetId;
      if (assetId == null) {
        state = const PublishState(stage: PublishStage.uploading);
        final res = await ref.read(uploadServiceProvider).upload(
              File(r.path),
              trimStart: r.trim?.start,
              trimEnd: r.trim?.end,
              onProgress: (p) => state =
                  PublishState(stage: PublishStage.uploading, progress: p),
              onProcessing: () =>
                  state = const PublishState(stage: PublishStage.processing),
            );
        assetId = res.assetId;
      }
      state = PublishState(stage: PublishStage.publishing, assetId: assetId);
      await ref.read(postsRepositoryProvider).create(
            assetId: assetId,
            title: r.title,
            description: r.description,
            category: r.category,
            audience: r.audience,
            listenMode: r.oneListen ? 'ONE_LISTEN' : 'UNLIMITED',
            replyPolicy: r.replyPolicy,
          );
      state = PublishState(stage: PublishStage.done, assetId: assetId);
    } catch (e) {
      state = PublishState(
        stage: PublishStage.error,
        assetId: state.assetId,
        error: toApiException(e).message,
      );
    }
  }
}

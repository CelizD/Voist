import 'dart:async';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:voist/app/app.dart';
import 'package:voist/core/network/api_client.dart';
import 'package:voist/features/feed/data/feed_repository.dart';
import 'package:voist/features/auth/data/auth_repository_impl.dart';
import 'package:voist/features/posts/data/posts_repository_impl.dart';
import 'package:voist/features/chats/data/chats_repository_impl.dart';
import 'package:voist/features/chats/data/chat_realtime.dart';
import 'package:voist/features/chats/domain/chats.dart';
import 'package:voist/features/chats/presentation/chats_providers.dart';
import 'package:voist/features/chats/presentation/chats_screens.dart';
import 'package:voist/features/playback/data/audio_engine.dart';
import 'package:voist/features/posts/data/upload_service.dart';
import 'package:voist/features/profile/data/profile_repository_impl.dart';
import 'package:voist/features/profile/presentation/profile_screen.dart';
import 'package:voist/features/recorder/data/recorder_service.dart';

import 'player_test.dart' show FakeEngine;
import 'support/fakes.dart';

Map<String, dynamic> msg(String id,
        {bool mine = false,
        int ms = 4000,
        String? status,
        bool? listened,
        Map<String, dynamic>? replyTo}) =>
    {
      if (status != null) 'status': status,
      if (listened != null) 'listened': listened,
      if (replyTo != null) 'replyTo': replyTo,
      'id': id,
      'conversationId': 'c1',
      'mine': mine,
      'durationMs': ms,
      'waveform': [10, 40, 90],
      'createdAt': DateTime.now().toUtc().toIso8601String(),
    };

Map<String, dynamic> conv(String id, String user,
        {int unread = 0, bool? mine, String? name}) =>
    {
      'id': id,
      'with': {'id': 'id-$user', 'username': user, 'displayName': name},
      'unread': unread,
      'lastMessage': mine == null
          ? null
          : {'id': 'm', 'mine': mine, 'durationMs': 12000, 'createdAt': 'x'},
      'lastMessageAt': DateTime.now().toUtc().toIso8601String(),
    };

class FakeRealtime implements ChatRealtime {
  final ctrl = StreamController<ChatEvent>.broadcast();
  final recording = <String>[];

  @override
  Stream<ChatEvent> get events => ctrl.stream;

  @override
  void sendRecording(String conversationId, bool on) =>
      recording.add('$conversationId:$on');

  @override
  void dispose() => ctrl.close();
}

class FakeChats implements ChatsRepository {
  List<Map<String, dynamic>> convs = [];
  List<Map<String, dynamic>> messagesNewestFirst = [];
  final calls = <String>[];
  Object? listError;
  Object? sendError;
  Object? openError;
  int sent = 0;
  final sends = <Map<String, String?>>[];

  @override
  Future<ConversationPage> conversations(
      {String? cursor, bool archived = false}) async {
    if (listError != null) throw listError!;
    return ConversationPage([
      for (final c in convs)
        if ((c['archived'] as bool? ?? false) == archived)
          ConversationSummary.fromJson(c)
    ], null);
  }

  @override
  Future<void> setSettings(String conversationId,
      {bool? muted, bool? archived}) async {
    calls.add('settings:$conversationId:muted=$muted:archived=$archived');
    for (final c in convs) {
      if (c['id'] != conversationId) continue;
      if (muted != null) c['muted'] = muted;
      if (archived != null) c['archived'] = archived;
    }
  }

  List<Map<String, dynamic>> requestItems = [];
  String state = 'ACTIVE';

  @override
  Future<ConversationPage> requests({String? cursor}) async => ConversationPage(
      [for (final c in requestItems) ConversationSummary.fromJson(c)], null);

  @override
  Future<void> accept(String conversationId) async {
    calls.add('accept:$conversationId');
    state = 'ACTIVE';
  }

  @override
  Future<void> decline(String conversationId) async =>
      calls.add('decline:$conversationId');

  @override
  Future<int> unreadCount() async =>
      convs.fold<int>(0, (a, c) => a + (c['unread'] as int));

  @override
  Future<ConversationSummary> open(String username) async {
    calls.add('open:$username');
    if (openError != null) throw openError!;
    return ConversationSummary.fromJson(conv('c9', username));
  }

  @override
  Future<MessagePage> messages(String conversationId, {String? cursor}) async =>
      MessagePage.fromJson(
          {'items': messagesNewestFirst, 'nextCursor': null, 'state': state});

  @override
  Future<ChatMessage> send(String conversationId, String assetId,
      {String? clientId, String? replyToId}) async {
    calls.add('send:$assetId');
    sends.add({'clientId': clientId, 'replyToId': replyToId});
    if (sendError != null) throw sendError!;
    final m = msg('new${++sent}', mine: true);
    messagesNewestFirst = [m, ...messagesNewestFirst];
    return ChatMessage.fromJson(m);
  }

  @override
  Future<void> markRead(String conversationId) async =>
      calls.add('read:$conversationId');

  @override
  Future<void> delete(String messageId) async {
    calls.add('delete:$messageId');
    messagesNewestFirst =
        messagesNewestFirst.where((m) => m['id'] != messageId).toList();
  }

  @override
  Future<String> playUrl(String messageId) async {
    calls.add('url:$messageId');
    return 'https://s3/$messageId.m4a';
  }
}

class StubUpload extends UploadService {
  StubUpload() : super(Dio(), Dio());
  final purposes = <String>[];

  @override
  Future<UploadResult> upload(
    File file, {
    String purpose = 'POST',
    String contentType = 'audio/mp4',
    Duration? trimStart,
    Duration? trimEnd,
    void Function(double progress)? onProgress,
    void Function()? onProcessing,
  }) async {
    purposes.add(purpose);
    return const UploadResult('asset-m1', 4000, [1, 2]);
  }
}

void main() {
  group('modelo', () {
    test('vista previa del último mensaje', () {
      expect(ConversationSummary.fromJson(conv('c', 'bob', mine: true)).preview,
          'Tú: Mensaje de voz · 0:12');
      expect(
          ConversationSummary.fromJson(conv('c', 'bob', mine: false)).preview,
          'Mensaje de voz · 0:12');
      expect(ConversationSummary.fromJson(conv('c', 'bob')).preview,
          'Sin mensajes');
    });

    test(
        'los mensajes llegan nuevos primero y se muestran en orden cronológico',
        () {
      final p = MessagePage.fromJson({
        'items': [msg('nuevo'), msg('viejo')],
        'nextCursor': 'z'
      });
      expect(p.items.map((m) => m.id), ['viejo', 'nuevo']);
      expect(p.nextCursor, 'z');
    });

    test('sin nombre se usa el usuario', () {
      expect(
          ConversationSummary.fromJson(conv('c', 'bob')).partner.name, 'bob');
      expect(
          ConversationSummary.fromJson(conv('c', 'bob', name: 'Bob R.'))
              .partner
              .name,
          'Bob R.');
    });
  });

  group('lista de chats', () {
    Future<FakeChats> pumpList(WidgetTester t, FakeChats repo) async {
      final router = GoRouter(routes: [
        GoRoute(path: '/', builder: (_, __) => const ChatsScreen()),
        GoRoute(
            path: '/chats/:id',
            builder: (_, s) => Text('chat ${s.pathParameters['id']}',
                key: const Key('opened'))),
      ]);
      await t.pumpWidget(ProviderScope(
        overrides: [chatsRepositoryProvider.overrideWithValue(repo)],
        child: MaterialApp.router(routerConfig: router),
      ));
      await t.pumpAndSettle();
      return repo;
    }

    testWidgets('sin conversaciones explica cómo empezar', (t) async {
      await pumpList(t, FakeChats());
      expect(find.byKey(const Key('chats-empty')), findsOneWidget);
    });

    testWidgets('muestra la persona, la vista previa y lo no oído', (t) async {
      await pumpList(
          t,
          FakeChats()
            ..convs = [
              conv('c1', 'bob', unread: 3, mine: false, name: 'Bob R.'),
              conv('c2', 'eva', mine: true),
            ]);
      expect(find.text('Bob R.'), findsOneWidget);
      expect(find.text('Mensaje de voz · 0:12'), findsOneWidget);
      expect(find.text('Tú: Mensaje de voz · 0:12'), findsOneWidget);
      expect(find.byKey(const Key('chat-unread-c1')), findsOneWidget);
      expect(find.byKey(const Key('chat-unread-c2')), findsNothing);
      await t.tap(find.byKey(const Key('chat-c1')));
      await t.pumpAndSettle();
      expect(find.text('chat c1'), findsOneWidget);
    });

    testWidgets('error con reintento', (t) async {
      final r = FakeChats()..listError = const ApiException('sin red');
      await pumpList(t, r);
      expect(find.byKey(const Key('chats-error')), findsOneWidget);
      r.listError = null;
      r.convs = [conv('c1', 'bob', mine: true)];
      await t.tap(find.byKey(const Key('chats-retry')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('chat-c1')), findsOneWidget);
    });
  });

  group('silenciar y archivar', () {
    Future<void> pumpList(WidgetTester t, FakeChats repo) async {
      await t.pumpWidget(ProviderScope(
        overrides: [chatsRepositoryProvider.overrideWithValue(repo)],
        child: const MaterialApp(home: ChatsScreen()),
      ));
      await t.pumpAndSettle();
    }

    testWidgets('el menú silencia y archiva; lo silenciado lleva su icono',
        (t) async {
      final r = FakeChats()
        ..convs = [
          conv('c1', 'bob', unread: 1, mine: false)..['muted'] = true,
          conv('c2', 'eva', mine: true),
        ];
      await pumpList(t, r);
      expect(find.byKey(const Key('chat-muted-c1')), findsOneWidget);
      expect(find.byKey(const Key('chat-muted-c2')), findsNothing);
      await t.tap(find.byKey(const Key('chat-menu-c1')));
      await t.pumpAndSettle();
      expect(find.text('Reactivar avisos'), findsOneWidget);
      await t.tap(find.byKey(const Key('chat-mute-c1')));
      await t.pumpAndSettle();
      expect(r.calls, contains('settings:c1:muted=false:archived=null'));
      await t.tap(find.byKey(const Key('chat-menu-c2')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('chat-archive-c2')));
      await t.pumpAndSettle();
      expect(r.calls, contains('settings:c2:muted=null:archived=true'));
      expect(
          find.byKey(const Key('chat-c2')), findsNothing); // sale de la bandeja
    });

    testWidgets('la pantalla de archivadas lista y permite desarchivar',
        (t) async {
      final r = FakeChats()
        ..convs = [conv('c2', 'eva', mine: true)..['archived'] = true];
      await t.pumpWidget(ProviderScope(
        overrides: [chatsRepositoryProvider.overrideWithValue(r)],
        child: const MaterialApp(home: ArchivedChatsScreen()),
      ));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('chat-c2')), findsOneWidget);
      await t.tap(find.byKey(const Key('chat-menu-c2')));
      await t.pumpAndSettle();
      expect(find.text('Desarchivar'), findsOneWidget);
      await t.tap(find.byKey(const Key('chat-archive-c2')));
      await t.pumpAndSettle();
      expect(r.calls, contains('settings:c2:muted=null:archived=false'));
      expect(find.byKey(const Key('archived-empty')), findsOneWidget);
    });
  });

  group('conversación', () {
    late StubUpload upload;
    late FakeRecorder rec;
    final engines = <FakeEngine>[];

    late FakeRealtime rt;

    Future<void> pumpChat(WidgetTester t, FakeChats repo) async {
      rt = FakeRealtime();
      engines.clear();
      upload = StubUpload();
      rec = FakeRecorder();
      await t.pumpWidget(ProviderScope(
        overrides: [
          chatsRepositoryProvider.overrideWithValue(repo),
          chatRealtimeProvider.overrideWithValue(rt),
          recorderServiceProvider.overrideWithValue(rec),
          recordingPathProvider.overrideWithValue(() async => '/tmp/m.m4a'),
          uploadServiceProvider.overrideWithValue(upload),
          audioEngineFactoryProvider.overrideWithValue(() {
            final e = FakeEngine();
            engines.add(e);
            return e;
          }),
        ],
        child: Consumer(builder: (ctx, ref, _) {
          ref.watch(chatRealtimeBinderProvider);
          return const MaterialApp(
              home: ChatScreen(
                  conversationId: 'c1',
                  partner: ChatPartner(id: 'u', username: 'bob')));
        }),
      ));
      await t.pumpAndSettle();
      // El temporizador de refresco se corta al desmontar la pantalla.
      addTearDown(() async {
        await t.pumpWidget(const SizedBox());
      });
    }

    testWidgets('vacía invita a enviar la primera voz y marca como leída',
        (t) async {
      final r = FakeChats();
      await pumpChat(t, r);
      expect(find.byKey(const Key('chat-empty')), findsOneWidget);
      expect(find.text('bob'), findsOneWidget);
      expect(r.calls, contains('read:c1'));
    });

    testWidgets('mis mensajes muestran enviado, entregado y escuchado',
        (t) async {
      final r = FakeChats()
        ..messagesNewestFirst = [
          msg('m3', mine: true, status: 'LISTENED'),
          msg('m2', mine: true, status: 'DELIVERED'),
          msg('m1', mine: true),
        ];
      await pumpChat(t, r);
      Text mark(String id) => t.widget<Text>(find.descendant(
          of: find.byKey(Key('msg-status-$id')), matching: find.byType(Text)));
      expect(mark('m1').data, '✓');
      expect(mark('m2').data, '✓✓');
      expect(mark('m3').data, 'Escuchado');
    });

    testWidgets('un evento en vivo refresca la conversación', (t) async {
      final r = FakeChats();
      await pumpChat(t, r);
      expect(find.byKey(const Key('msg-play-m9')), findsNothing);
      r.messagesNewestFirst = [msg('m9')];
      rt.ctrl.add(const ChatEvent('message', conversationId: 'c1'));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('msg-play-m9')), findsOneWidget);
    });

    testWidgets('«grabando…» aparece y se apaga solo', (t) async {
      await pumpChat(t, FakeChats());
      expect(find.byKey(const Key('chat-recording')), findsNothing);
      rt.ctrl.add(const ChatEvent('recording',
          conversationId: 'c1', userId: 'u', on: true));
      await t.pump();
      await t.pump();
      expect(find.byKey(const Key('chat-recording')), findsOneWidget);
      await t.pump(const Duration(seconds: 7));
      expect(find.byKey(const Key('chat-recording')), findsNothing);
      // lo de otra conversación no cuenta
      rt.ctrl.add(const ChatEvent('recording',
          conversationId: 'otra', userId: 'u', on: true));
      await t.pump();
      expect(find.byKey(const Key('chat-recording')), findsNothing);
    });

    testWidgets('al grabar avisa «grabando» y al parar lo apaga', (t) async {
      await pumpChat(t, FakeChats());
      await t.tap(find.byKey(const Key('chat-compose')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('reply-record')));
      await t.pump();
      expect(rt.recording, ['c1:true']);
      await t.tap(find.byKey(const Key('reply-stop')));
      await t.pumpAndSettle();
      expect(rt.recording, ['c1:true', 'c1:false']);
    });

    testWidgets('al terminar un mensaje suena el siguiente sin oír', (t) async {
      final r = FakeChats()
        ..messagesNewestFirst = [
          msg('m4', mine: true),
          msg('m3', listened: false),
          msg('m2', listened: true),
          msg('m1', listened: false),
        ];
      await pumpChat(t, r);
      await t.tap(find.byKey(const Key('msg-play-m1')));
      await t.pumpAndSettle();
      expect(r.calls, contains('url:m1'));
      expect(r.calls, isNot(contains('url:m2'))); // ya oído: se salta
      engines.single.done.add(null); // termina m1
      await t.pumpAndSettle();
      expect(r.calls, contains('url:m3')); // pasa solo al siguiente sin oír
      expect(r.calls, isNot(contains('url:m4'))); // lo mío no suena solo
      engines.last.done.add(null);
      await t.pumpAndSettle();
      expect(r.calls.where((c) => c.startsWith('url:')).length, 2); // fin
    });

    testWidgets('responder a un mensaje: aviso, replyToId y clientId estable',
        (t) async {
      final r = FakeChats()..messagesNewestFirst = [msg('m1')];
      await pumpChat(t, r);
      await t.tap(find.byKey(const Key('msg-reply-m1')));
      await t.pump();
      expect(find.byKey(const Key('chat-replying')), findsOneWidget);
      await t.tap(find.byKey(const Key('chat-replying-cancel')));
      await t.pump();
      expect(find.byKey(const Key('chat-replying')), findsNothing);
      await t.tap(find.byKey(const Key('msg-reply-m1')));
      await t.pump();
      Future<void> record() async {
        await t.tap(find.byKey(const Key('chat-compose')));
        await t.pumpAndSettle();
        await t.tap(find.byKey(const Key('reply-record')));
        await t.pump();
        await t.tap(find.byKey(const Key('reply-stop')));
        await t.pumpAndSettle();
      }

      await record();
      // el primer envío falla: el reintento dentro de la misma hoja usa el mismo clientId
      r.sendError = const ApiException('Sin red');
      await t.tap(find.byKey(const Key('reply-send')));
      await t.pumpAndSettle();
      r.sendError = null;
      await t.tap(find.byKey(const Key('reply-send')));
      await t.pumpAndSettle();
      expect(r.sends.length, 2);
      expect(r.sends.first['clientId'], isNotNull);
      expect(r.sends.first['clientId'], r.sends.last['clientId']);
      expect(r.sends.last['replyToId'], 'm1');
      expect(find.byKey(const Key('chat-replying')), findsNothing);
      // otro mensaje nuevo: otro clientId y sin respuesta
      await record();
      await t.tap(find.byKey(const Key('reply-send')));
      await t.pumpAndSettle();
      expect(r.sends.last['replyToId'], isNull);
      expect(r.sends.last['clientId'], isNot(r.sends.first['clientId']));
    });

    testWidgets('la tarjeta de «en respuesta a» y el mensaje borrado',
        (t) async {
      final r = FakeChats()
        ..messagesNewestFirst = [
          msg('m3', replyTo: {'id': 'x', 'unavailable': true}),
          msg('m2',
              mine: true,
              replyTo: {'id': 'm1', 'mine': false, 'durationMs': 3000}),
          msg('m1'),
        ];
      await pumpChat(t, r);
      expect(find.text('↩ En respuesta a su mensaje · 0:03'), findsOneWidget);
      expect(find.text('↩ Mensaje que ya no está disponible'), findsOneWidget);
    });

    testWidgets('solo se puede borrar lo propio y tocar play pide la URL',
        (t) async {
      final r = FakeChats()
        ..messagesNewestFirst = [msg('m2', mine: true), msg('m1')];
      await pumpChat(t, r);
      expect(find.byKey(const Key('msg-delete-m2')), findsOneWidget);
      expect(find.byKey(const Key('msg-delete-m1')), findsNothing);
      expect(r.calls, isNot(contains('url:m1'))); // nada se precarga
      await t.tap(find.byKey(const Key('msg-play-m1')));
      await t.pumpAndSettle();
      expect(r.calls, contains('url:m1'));
      await t.tap(find.byKey(const Key('msg-delete-m2')));
      await t.pumpAndSettle();
      expect(r.calls, contains('delete:m2'));
      expect(find.byKey(const Key('msg-play-m2')), findsNothing);
    });

    testWidgets('grabar y enviar sube como MESSAGE y muestra el mensaje',
        (t) async {
      final r = FakeChats();
      await pumpChat(t, r);
      await t.tap(find.byKey(const Key('chat-compose')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('reply-record')));
      await t.pump();
      await t.tap(find.byKey(const Key('reply-stop')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('reply-send')));
      await t.pumpAndSettle();
      expect(upload.purposes, ['MESSAGE']);
      expect(r.calls, contains('send:asset-m1'));
      expect(find.byKey(const Key('msg-play-new1')), findsOneWidget);
    });

    testWidgets('si enviar falla, avisa y no se cierra', (t) async {
      final r = FakeChats()..sendError = const ApiException('Bloqueado');
      await pumpChat(t, r);
      await t.tap(find.byKey(const Key('chat-compose')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('reply-record')));
      await t.pump();
      await t.tap(find.byKey(const Key('reply-stop')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('reply-send')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('reply-composer-error')), findsOneWidget);
      expect(find.text('Bloqueado'), findsOneWidget);
    });
  });

  group('desde el perfil', () {
    Future<void> pumpProfile(WidgetTester t, FakeChats chats,
        {bool self = false}) async {
      final router = GoRouter(routes: [
        GoRoute(
            path: '/',
            builder: (_, __) => const ProfileScreen(username: 'bob')),
        GoRoute(
            path: '/chats/:id',
            builder: (_, s) => Text('chat ${s.pathParameters['id']}',
                key: const Key('opened'))),
      ]);
      await t.pumpWidget(ProviderScope(
        overrides: [
          profileRepositoryProvider.overrideWithValue(FakeProfileRepository(
              profileJson(username: 'bob', isSelf: self))),
          chatsRepositoryProvider.overrideWithValue(chats),
          authRepositoryProvider
              .overrideWithValue(FakeAuthRepository(restored: ana)),
          postsRepositoryProvider.overrideWithValue(FakePostsRepository()),
        ],
        child: MaterialApp.router(routerConfig: router),
      ));
      await t.pumpAndSettle();
    }

    testWidgets('«Enviar mensaje de voz» abre la conversación', (t) async {
      final chats = FakeChats();
      await pumpProfile(t, chats);
      await t.ensureVisible(find.byKey(const Key('message-user')));
      await t.tap(find.byKey(const Key('message-user')));
      await t.pumpAndSettle();
      expect(chats.calls, ['open:bob']);
      expect(find.text('chat c9'), findsOneWidget);
    });

    testWidgets('si abrir falla muestra el motivo', (t) async {
      final chats = FakeChats()..openError = const ApiException('No existe');
      await pumpProfile(t, chats);
      await t.ensureVisible(find.byKey(const Key('message-user')));
      await t.tap(find.byKey(const Key('message-user')));
      await t.pumpAndSettle();
      expect(find.text('No existe'), findsOneWidget);
    });

    testWidgets('en el perfil propio no hay botón', (t) async {
      await pumpProfile(t, FakeChats(), self: true);
      expect(find.byKey(const Key('message-user')), findsNothing);
    });
  });

  testWidgets('la pestaña Chats muestra lo no oído y abre la lista', (t) async {
    final chats = FakeChats()
      ..convs = [conv('c1', 'bob', unread: 2, mine: false)];
    final c = ProviderContainer(overrides: [
      authRepositoryProvider
          .overrideWithValue(FakeAuthRepository(restored: ana)),
      chatsRepositoryProvider.overrideWithValue(chats),
      profileRepositoryProvider.overrideWithValue(
          FakeProfileRepository(profileJson(username: 'bob'))),
      postsRepositoryProvider.overrideWithValue(FakePostsRepository()),
      feedRepositoryProvider.overrideWithValue(FakeFeedRepository()),
    ]);
    addTearDown(c.dispose);
    await t.pumpWidget(
        UncontrolledProviderScope(container: c, child: const VoistApp()));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('chats-badge')), findsOneWidget);
    await t.tap(find.text('Chats').last);
    await t.pumpAndSettle();
    expect(find.byKey(const Key('chat-c1')), findsOneWidget);
  });
}

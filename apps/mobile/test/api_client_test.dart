import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:voist/core/network/api_client.dart';
import 'package:voist/core/storage/token_storage.dart';

import 'support/fake_adapter.dart';

void main() {
  late MemoryTokenStorage storage;
  var expired = 0;

  setUp(() {
    storage = MemoryTokenStorage(const Tokens('old-access', 'old-refresh'));
    expired = 0;
  });

  Dio build(FakeAdapter a) => createApiDio(
        baseUrl: 'http://api.test/v1',
        storage: storage,
        onSessionExpired: () => expired++,
        adapter: a,
      );

  test('añade el token a las peticiones', () async {
    final a = FakeAdapter((o, b) => jsonBody({'ok': true}));
    await build(a).get<dynamic>('/auth/me');
    expect(a.log.single.headers['Authorization'], 'Bearer old-access');
  });

  test('ante un 401 renueva la sesión, guarda los tokens nuevos y reintenta',
      () async {
    final a = FakeAdapter((o, b) {
      if (o.path == '/auth/refresh') {
        expect(bodyJson(b)['refreshToken'], 'old-refresh');
        return jsonBody(
            {'accessToken': 'new-access', 'refreshToken': 'new-refresh'});
      }
      return o.headers['Authorization'] == 'Bearer new-access'
          ? jsonBody({'ok': true})
          : jsonBody({'message': 'Unauthorized'}, 401);
    });
    final res = await build(a).get<dynamic>('/auth/me');
    expect(res.statusCode, 200);
    final t = await storage.read();
    expect(t!.access, 'new-access');
    expect(t.refresh, 'new-refresh');
    expect(expired, 0);
  });

  test('varias peticiones fallidas a la vez provocan UN solo refresh',
      () async {
    final a = FakeAdapter((o, b) async {
      if (o.path == '/auth/refresh') {
        await Future<void>.delayed(const Duration(milliseconds: 20));
        return jsonBody(
            {'accessToken': 'new-access', 'refreshToken': 'new-refresh'});
      }
      return o.headers['Authorization'] == 'Bearer new-access'
          ? jsonBody({'path': o.path})
          : jsonBody({'message': 'Unauthorized'}, 401);
    });
    final dio = build(a);
    final results = await Future.wait([
      dio.get<dynamic>('/a'),
      dio.get<dynamic>('/b'),
      dio.get<dynamic>('/c'),
    ]);
    expect(results.every((r) => r.statusCode == 200), isTrue);
    expect(a.count('POST', '/auth/refresh'), 1);
  });

  test('si el refresh es rechazado limpia la sesión y avisa', () async {
    final a = FakeAdapter((o, b) => o.path == '/auth/refresh'
        ? jsonBody({'message': 'Token inválido'}, 401)
        : jsonBody({'message': 'Unauthorized'}, 401));
    await expectLater(
        build(a).get<dynamic>('/auth/me'), throwsA(isA<DioException>()));
    expect(await storage.read(), isNull);
    expect(expired, 1);
  });

  test('un fallo de red al renovar NO cierra la sesión', () async {
    final a = FakeAdapter((o, b) {
      if (o.path == '/auth/refresh') {
        throw DioException(
            requestOptions: o, type: DioExceptionType.connectionError);
      }
      return jsonBody({'message': 'Unauthorized'}, 401);
    });
    await expectLater(
        build(a).get<dynamic>('/auth/me'), throwsA(isA<DioException>()));
    expect((await storage.read())!.refresh, 'old-refresh');
    expect(expired, 0);
  });

  test('las rutas públicas no llevan token ni disparan refresh', () async {
    final a = FakeAdapter(
        (o, b) => jsonBody({'message': 'Credenciales inválidas'}, 401));
    await expectLater(
      build(a).post<dynamic>('/auth/login', options: publicOptions()),
      throwsA(isA<DioException>()),
    );
    expect(a.log.single.headers.containsKey('Authorization'), isFalse);
    expect(a.count('POST', '/auth/refresh'), 0);
  });

  test('toApiException traduce mensajes del servidor y errores de red', () {
    final e = DioException(
      requestOptions: RequestOptions(),
      response: Response(
        requestOptions: RequestOptions(),
        statusCode: 400,
        data: {
          'message': ['email inválido', 'password corta']
        },
      ),
      type: DioExceptionType.badResponse,
    );
    expect(toApiException(e).message, 'email inválido\npassword corta');
    final net = toApiException(
      DioException(
          requestOptions: RequestOptions(),
          type: DioExceptionType.connectionError),
    );
    expect(net.isNetwork, isTrue);
  });
}

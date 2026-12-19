import { generateKeyPairSync } from 'crypto';
import { createServer, IncomingMessage, Server } from 'http';
import { AddressInfo } from 'net';
import { decodeJwt } from 'jose';
import { buildPushSenderFromEnv, FcmPushSender, NoopPushSender } from './push';
import { NotificationsService } from './notifications.service';

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const sa = { project_id: 'voist-test', client_email: 'push@voist-test.iam.example', private_key: PEM };
const msg = { title: 'voist.', body: 'bob empezó a seguirte', data: { type: 'FOLLOW' } };

const readBody = (req: IncomingMessage) =>
  new Promise<string>((ok) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => ok(b)); });

describe('FcmPushSender', () => {
  let server: Server;
  let base: string;
  let tokenCalls = 0;
  const sends: { auth?: string; body: any }[] = [];
  let sendStatus = 200;
  let sendText = '{}';

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const body = await readBody(req);
      if (req.url === '/token') {
        tokenCalls++;
        const assertion = new URLSearchParams(body).get('assertion')!;
        const claims = decodeJwt(assertion);
        expect(claims.iss).toBe(sa.client_email);
        expect(claims.scope).toBe('https://www.googleapis.com/auth/firebase.messaging');
        res.setHeader('content-type', 'application/json').end(JSON.stringify({ access_token: 'acc-1', expires_in: 3600 }));
      } else if (req.url === '/v1/projects/voist-test/messages:send') {
        sends.push({ auth: req.headers.authorization, body: JSON.parse(body) });
        res.statusCode = sendStatus;
        res.end(sendText);
      } else {
        res.statusCode = 500;
        res.end();
      }
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((ok) => server.close(ok)));
  beforeEach(() => { sends.length = 0; sendStatus = 200; sendText = '{}'; });

  const naps: number[] = [];
  const sender = () => new FcmPushSender(sa, `${base}/token`, base, fetch, async (ms) => { naps.push(ms); });

  it('autentica con un JWT firmado, cachea el token y envía el mensaje', async () => {
    const s = sender();
    expect(await s.send('tok-android', 'ANDROID', msg)).toBe('sent');
    expect(await s.send('tok-ios', 'IOS', msg)).toBe('sent');
    expect(tokenCalls).toBe(1); // el token de acceso se reutiliza
    expect(sends[0].auth).toBe('Bearer acc-1');
    expect(sends[0].body.message).toMatchObject({ token: 'tok-android', notification: { title: 'voist.' }, data: { type: 'FOLLOW' }, android: { priority: 'HIGH' } });
    expect(sends[1].body.message.apns.headers['apns-priority']).toBe('10');
  });

  it('distingue token inválido de fallo transitorio', async () => {
    const s = sender();
    sendStatus = 404; sendText = '{"error":{"status":"NOT_FOUND"}}';
    expect(await s.send('t', 'ANDROID', msg)).toBe('invalid-token');
    sendStatus = 400; sendText = '{"error":{"status":"INVALID_ARGUMENT"}}';
    expect(await s.send('t', 'ANDROID', msg)).toBe('invalid-token');
    sendStatus = 500; sendText = 'boom';
    expect(await s.send('t', 'ANDROID', msg)).toBe('failed');
  });

  describe('reintentos (F10.12) y colapso de duplicados', () => {
    beforeEach(() => { naps.length = 0; sends.length = 0; sendStatus = 200; sendText = '{}'; });

    it('un 5xx pasajero se reintenta con espera creciente hasta que entra', async () => {
      const s = sender();
      let n = 0;
      const orig = sends.push.bind(sends);
      sends.push = ((x: any) => { n++; if (n >= 3) sendStatus = 200; return orig(x); }) as any;
      sendStatus = 503;
      expect(await s.send('t', 'ANDROID', msg)).toBe('sent');
      expect(sends.length).toBe(3);
      expect(naps).toEqual([500, 1000]);
      sends.push = orig;
    });

    it('si sigue fallando se rinde tras 3 intentos sin lanzar', async () => {
      const s = sender();
      sendStatus = 429;
      expect(await s.send('t', 'ANDROID', msg)).toBe('failed');
      expect(sends.length).toBe(3);
    });

    it('un rechazo definitivo (403) o un token inválido no se reintentan', async () => {
      const s = sender();
      sendStatus = 403; sendText = '{}';
      expect(await s.send('t', 'ANDROID', msg)).toBe('rejected');
      expect(sends.length).toBe(1);
      sends.length = 0;
      sendStatus = 404; sendText = '{"error":{"status":"NOT_FOUND"}}';
      expect(await s.send('t', 'ANDROID', msg)).toBe('invalid-token');
      expect(sends.length).toBe(1);
    });

    it('la clave de colapso viaja acotada a 64 bytes (Android e iOS)', async () => {
      const s = sender();
      const long = { ...msg, collapseKey: `LIKE:${'a'.repeat(36)}:${'b'.repeat(36)}` };
      await s.send('t1', 'ANDROID', long);
      await s.send('t2', 'IOS', long);
      expect(sends[0].body.message.android.collapse_key).toMatch(/^[0-9a-f]{40}$/);
      expect(sends[1].body.message.apns.headers['apns-collapse-id']).toBe(sends[0].body.message.android.collapse_key);
      await s.send('t3', 'ANDROID', msg); // sin clave no se manda
      expect(sends[2].body.message.android.collapse_key).toBeUndefined();
    });
  });

  it('un fallo de red no lanza', async () => {
    const s = new FcmPushSender(sa, 'http://127.0.0.1:1/token', 'http://127.0.0.1:1', fetch, async () => {});
    expect(await s.send('t', 'ANDROID', msg)).toBe('failed');
  });
});

describe('buildPushSenderFromEnv', () => {
  const old = process.env.FCM_SERVICE_ACCOUNT_JSON;
  afterEach(() => { if (old === undefined) delete process.env.FCM_SERVICE_ACCOUNT_JSON; else process.env.FCM_SERVICE_ACCOUNT_JSON = old; });

  it('sin configuración o con una inválida no envía nada', () => {
    delete process.env.FCM_SERVICE_ACCOUNT_JSON;
    expect(buildPushSenderFromEnv()).toBeInstanceOf(NoopPushSender);
    process.env.FCM_SERVICE_ACCOUNT_JSON = '{"project_id":"x"}';
    expect(buildPushSenderFromEnv().enabled).toBe(false);
    process.env.FCM_SERVICE_ACCOUNT_JSON = 'no es json';
    expect(buildPushSenderFromEnv().enabled).toBe(false);
  });

  it('con una cuenta de servicio completa queda activo', () => {
    process.env.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify(sa);
    expect(buildPushSenderFromEnv().enabled).toBe(true);
  });
});

describe('NotificationsService + push', () => {
  const setup = (result: 'sent' | 'invalid-token' | 'failed') => {
    const prisma: any = {
      notificationPreference: { findUnique: jest.fn().mockResolvedValue(null) },
      block: { count: jest.fn().mockResolvedValue(0) },
      mute: { count: jest.fn().mockResolvedValue(0) },
      notification: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
      user: { findUnique: jest.fn().mockResolvedValue({ username: 'bob', displayName: 'Bob Rivera' }) },
      pushDevice: {
        findMany: jest.fn().mockResolvedValue([{ id: 'd1', token: 't1', platform: 'ANDROID' }, { id: 'd2', token: 't2', platform: 'IOS' }]),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const push = { enabled: true, send: jest.fn().mockResolvedValue(result) };
    return { prisma, push, svc: new NotificationsService(prisma, push) };
  };
  const flush = () => new Promise((r) => setTimeout(r, 10));

  it('envía a cada dispositivo con el nombre de quien actuó y los datos para abrir la pantalla', async () => {
    const { svc, push } = setup('sent');
    await svc.notify({ userId: 'u1', actorId: 'u2', type: 'LIKE', postId: 'p1' });
    await flush();
    expect(push.send).toHaveBeenCalledTimes(2);
    expect(push.send.mock.calls[0][2]).toMatchObject({ body: 'A Bob Rivera le gustó tu audio', data: { type: 'LIKE', postId: 'p1', username: 'bob', link: '/p/p1' }, collapseKey: 'LIKE:u2:p1' });
  });

  it('borra los tokens que el proveedor da por inválidos', async () => {
    const { svc, prisma } = setup('invalid-token');
    await svc.notify({ userId: 'u1', actorId: 'u2', type: 'FOLLOW' });
    await flush();
    expect(prisma.pushDevice.deleteMany).toHaveBeenCalledTimes(2);
  });

  it('un aviso repetido (ya existía) no vuelve a enviar push', async () => {
    const { svc, prisma, push } = setup('sent');
    prisma.notification.createMany.mockResolvedValue({ count: 0 });
    await svc.notify({ userId: 'u1', actorId: 'u2', type: 'FOLLOW' });
    await flush();
    expect(push.send).not.toHaveBeenCalled();
  });

  it('un fallo al guardar nunca rompe la acción que lo origina', async () => {
    const { svc, prisma } = setup('sent');
    prisma.notification.createMany.mockRejectedValue(new Error('db caída'));
    await expect(svc.notify({ userId: 'u1', actorId: 'u2', type: 'FOLLOW' })).resolves.toBeUndefined();
  });

  it('no avisa a uno mismo, a bloqueados ni a silenciados', async () => {
    const a = setup('sent');
    await a.svc.notify({ userId: 'u1', actorId: 'u1', type: 'LIKE' });
    expect(a.prisma.notification.createMany).not.toHaveBeenCalled();
    const b = setup('sent');
    b.prisma.block.count.mockResolvedValue(1);
    await b.svc.notify({ userId: 'u1', actorId: 'u2', type: 'FOLLOW' });
    expect(b.prisma.notification.createMany).not.toHaveBeenCalled();
    const c = setup('sent');
    c.prisma.mute.count.mockResolvedValue(1);
    await c.svc.notify({ userId: 'u1', actorId: 'u2', type: 'FOLLOW' });
    expect(c.prisma.notification.createMany).not.toHaveBeenCalled();
  });

  it('mensaje de voz: push con la conversación, sin crear aviso en la bandeja', async () => {
    const { svc, prisma, push } = setup('sent');
    await svc.pushMessage('u1', 'u2', 'c1');
    expect(push.send).toHaveBeenCalledTimes(2);
    expect(push.send.mock.calls[0][2]).toMatchObject({
      body: 'Bob Rivera te envió un mensaje de voz', data: { type: 'MESSAGE', conversationId: 'c1', username: 'bob' },
    });
    expect(prisma.notification.createMany).not.toHaveBeenCalled();
  });

  it('mensaje de voz: nada si hay bloqueo o silencio, y nunca lanza', async () => {
    const a = setup('sent');
    a.prisma.block.count.mockResolvedValue(1);
    await a.svc.pushMessage('u1', 'u2', 'c1');
    const b = setup('sent');
    b.prisma.mute.count.mockResolvedValue(1);
    await b.svc.pushMessage('u1', 'u2', 'c1');
    expect(a.push.send).not.toHaveBeenCalled();
    expect(b.push.send).not.toHaveBeenCalled();
    const c = setup('sent');
    c.prisma.pushDevice.findMany.mockRejectedValue(new Error('db'));
    await expect(c.svc.pushMessage('u1', 'u2', 'c1')).resolves.toBeUndefined();
  });
});

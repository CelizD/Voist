import { Injectable, Logger, OnModuleDestroy, OnApplicationBootstrap } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { IncomingMessage } from 'http';
import type { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';

export const CHAT_WS_PATH = '/v1/chats/ws';
const HEARTBEAT_MS = 30_000;
const MAX_CONNECTIONS_PER_USER = 5;
const MAX_INBOUND_PER_SECOND = 10;

export type ServerEvent =
  | { type: 'message'; conversationId: string }
  | { type: 'conversation'; conversationId: string } // cambió el estado (solicitud aceptada…)
  | { type: 'delivered'; conversationId: string }
  | { type: 'played'; conversationId: string; messageId: string }
  | { type: 'recording'; conversationId: string; userId: string; on: boolean };

/** Quién puede recibir «grabando…»: lo decide el servicio de chats (membresía, bloqueos). */
export type RecordingGate = (userId: string, conversationId: string) => Promise<string | null>;

/**
 * Canal en tiempo real de los chats (WebSocket en `/v1/chats/ws?access_token=…`). Solo avisa de que algo cambió:
 * el contenido (y su autorización) sigue yendo por la API REST, así que un evento nunca filtra audio ni datos privados.
 * El registro de conexiones vive en este proceso: con varias réplicas hará falta un bus (Redis pub/sub); hasta
 * entonces el sondeo del cliente cubre el hueco.
 */
@Injectable()
export class RealtimeService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(RealtimeService.name);
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  private readonly conns = new Map<string, Set<WebSocket>>();
  private heartbeat?: NodeJS.Timeout;
  private gate: RecordingGate = async () => null;

  constructor(private readonly host: HttpAdapterHost, private readonly jwt: JwtService) {}

  /** El servicio de chats registra aquí su comprobación de «grabando…». */
  setRecordingGate(g: RecordingGate) { this.gate = g; }

  onApplicationBootstrap() {
    const server = this.host.httpAdapter?.getHttpServer();
    if (!server) return;
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => void this.upgrade(req, socket, head));
    this.heartbeat = setInterval(() => {
      for (const set of this.conns.values()) for (const ws of set) {
        if ((ws as WebSocket & { alive?: boolean }).alive === false) { ws.terminate(); continue; }
        (ws as WebSocket & { alive?: boolean }).alive = false;
        ws.ping();
      }
    }, HEARTBEAT_MS);
    this.heartbeat.unref();
  }

  onModuleDestroy() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const set of this.conns.values()) for (const ws of set) ws.terminate();
    this.conns.clear();
    this.wss.close();
  }

  private reject(socket: Duplex, status: string) {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  }

  private async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname !== CHAT_WS_PATH) { socket.destroy(); return; } // aquí no hay otros WebSockets
    let userId: string;
    try {
      const token = url.searchParams.get('access_token') ?? '';
      userId = (await this.jwt.verifyAsync<{ sub: string }>(token)).sub;
    } catch {
      return this.reject(socket, '401 Unauthorized');
    }
    if ((this.conns.get(userId)?.size ?? 0) >= MAX_CONNECTIONS_PER_USER) return this.reject(socket, '429 Too Many Requests');
    this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(userId, ws));
  }

  private accept(userId: string, ws: WebSocket) {
    const set = this.conns.get(userId) ?? new Set<WebSocket>();
    this.conns.set(userId, set);
    set.add(ws);
    const w = ws as WebSocket & { alive?: boolean };
    w.alive = true;
    ws.on('pong', () => { w.alive = true; });
    let windowStart = Date.now(), count = 0;
    ws.on('message', (data) => {
      const now = Date.now();
      if (now - windowStart > 1000) { windowStart = now; count = 0; }
      if (++count > MAX_INBOUND_PER_SECOND) return; // se ignora el exceso, no se cierra
      void this.inbound(userId, data.toString()).catch((e) => this.log.debug(`ws entrante: ${(e as Error).message}`));
    });
    const drop = () => { set.delete(ws); if (set.size === 0) this.conns.delete(userId); };
    ws.on('close', drop);
    ws.on('error', drop);
    ws.send(JSON.stringify({ type: 'ready' }));
  }

  /** Lo único que acepta el servidor del cliente: «estoy grabando / ya no» en una conversación propia. */
  private async inbound(userId: string, raw: string) {
    let m: { type?: string; conversationId?: string; on?: boolean };
    try { m = JSON.parse(raw); } catch { return; }
    if (m.type !== 'recording' || typeof m.conversationId !== 'string' || typeof m.on !== 'boolean') return;
    const to = await this.gate(userId, m.conversationId);
    if (to) this.emit(to, { type: 'recording', conversationId: m.conversationId, userId, on: m.on });
  }

  emit(userId: string, event: ServerEvent) {
    const set = this.conns.get(userId);
    if (!set) return;
    const data = JSON.stringify(event);
    for (const ws of set) if (ws.readyState === WebSocket.OPEN) ws.send(data);
  }

  /** ¿Tiene esta persona alguna conexión abierta ahora (en este proceso)? */
  isOnline(userId: string) { return (this.conns.get(userId)?.size ?? 0) > 0; }
}

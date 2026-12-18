import {
  ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException, UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ListenSession, Post, Prisma } from '@prisma/client';
import { StorageService } from '../audio/storage.service';
import { PostsService } from '../posts/posts.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  AHEAD_MS, FINISH_TOLERANCE_MS, HARD_CAP_MS, RESUME_WINDOW_MS, STALE_MS, elapsedMs, firstAllowedSegment,
  lastAllowedSegment, segmentAt, segmentStarts, settle,
} from './playback.clock';

const UNLIMITED_URL_TTL_S = 300;
const code = (c: string, message: string) => ({ code: c, message });

interface ListenClaims { sid: string; sub: string; dev: string; typ: 'listen' }

@Injectable()
export class PlaybackService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly jwt: JwtService,
  ) {}

  /** Los permisos de escucha usan otra clave: un token de fragmentos nunca sirve como sesión de usuario. */
  private get listenSecret() {
    return `${process.env.JWT_SECRET}:listen`;
  }

  private issueToken(s: ListenSession, durationMs: number) {
    const ttl = Math.ceil((durationMs + HARD_CAP_MS) / 1000);
    return this.jwt.sign({ sid: s.id, sub: s.userId, dev: s.deviceId, typ: 'listen' } satisfies ListenClaims, {
      secret: this.listenSecret, expiresIn: ttl,
    });
  }

  private verify(token: string | undefined, sid: string): ListenClaims {
    try {
      const c = this.jwt.verify<ListenClaims>(token ?? '', { secret: this.listenSecret });
      if (c.typ !== 'listen' || c.sid !== sid) throw new Error();
      return c;
    } catch {
      throw new UnauthorizedException('Credencial de escucha no válida');
    }
  }

  // ───────────────────────── iniciar / continuar ─────────────────────────

  async play(userId: string, postId: string, dto: { deviceId: string; autoplay?: boolean; confirmed?: boolean }) {
    const post = await this.prisma.post.findFirst({
      where: { AND: [{ id: postId }, PostsService.visibleWhere(userId)] },
    });
    if (!post || !post.audioKey) throw new NotFoundException('Publicación no encontrada');

    // El autor se escucha a sí mismo sin límite; el modo ilimitado no usa sesión.
    if (post.listenMode === 'UNLIMITED' || post.authorId === userId) {
      await this.registerPlay(userId, post);
      return {
        mode: 'UNLIMITED' as const, durationMs: post.durationMs,
        url: await this.storage.presignGet(post.audioKey, UNLIMITED_URL_TTL_S), expiresInSeconds: UNLIMITED_URL_TTL_S,
      };
    }

    // OneListen: abrir una publicación no consume; el autoplay no lo inicia sin confirmación explícita.
    if (dto.autoplay && !dto.confirmed) {
      throw new ConflictException(code('CONFIRMATION_REQUIRED', 'Este audio es de una sola escucha: confírmalo para empezar'));
    }
    if (post.segmentsMs.length === 0) {
      throw new UnprocessableEntityException(code('NOT_STREAMABLE', 'Este audio aún no está listo para OneListen'));
    }
    const session = await this.acquire(userId, post, dto.deviceId);
    return this.sessionView(session, post);
  }

  /** Reserva atómica de la única sesión de (usuario, publicación); si existe, la reanuda. */
  private async acquire(userId: string, post: Post, deviceId: string): Promise<ListenSession> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const now = new Date();
      const existing = await this.prisma.listenSession.findUnique({ where: { postId_userId: { postId: post.id, userId } } });
      if (!existing) {
        try {
          const created = await this.prisma.listenSession.create({
            data: {
              postId: post.id, userId, deviceId, status: 'ACTIVE', resumedAt: now, lastSeenAt: now,
              expiresAt: new Date(now.getTime() + (post.durationMs ?? 0) + HARD_CAP_MS),
            },
          });
          await this.registerPlay(userId, post);
          return created;
        } catch (e) {
          // Otra petición simultánea la creó primero: se continúa con esa (la restricción única la hace la única).
          if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue;
          throw e;
        }
      }

      const s = await this.settled(existing, post.durationMs ?? 0, now);
      if (s.status === 'CONSUMED') throw new ForbiddenException(code('ONE_LISTEN_CONSUMED', 'Ya escuchaste este audio'));
      if (s.status === 'EXPIRED') throw new ForbiddenException(code('ONE_LISTEN_EXPIRED', 'La escucha caducó'));

      if (s.status === 'ACTIVE') {
        if (s.deviceId !== deviceId) {
          throw new ConflictException(code('ACTIVE_ON_OTHER_DEVICE', 'Este audio se está escuchando en otro dispositivo'));
        }
        await this.prisma.listenSession.updateMany({ where: { id: s.id, status: 'ACTIVE' }, data: { lastSeenAt: now } });
        return { ...s, lastSeenAt: now };
      }
      // PAUSADA → ACTIVA (cualquier dispositivo: cambiar de dispositivo no reinicia el permiso).
      const res = await this.prisma.listenSession.updateMany({
        where: { id: s.id, status: 'PAUSED' },
        data: { status: 'ACTIVE', deviceId, resumedAt: now, lastSeenAt: now, pausedAt: null },
      });
      if (res.count === 1) return { ...s, status: 'ACTIVE', deviceId, resumedAt: now, lastSeenAt: now, pausedAt: null };
      // Perdió una carrera: se vuelve a evaluar el estado real.
    }
    throw new ConflictException(code('BUSY', 'Inténtalo de nuevo'));
  }

  /** Primera reproducción de un usuario en una publicación: alta en el historial y +1 al contador. */
  private async registerPlay(userId: string, post: Post) {
    const created = await this.prisma.playHistory.createMany({ data: [{ userId, postId: post.id }], skipDuplicates: true });
    if (created.count === 1) {
      await this.prisma.post.update({ where: { id: post.id }, data: { playCount: { increment: 1 } } });
    } else {
      await this.prisma.playHistory.update({
        where: { userId_postId: { userId, postId: post.id } }, data: { plays: { increment: 1 }, lastPlayedAt: new Date() },
      });
    }
  }

  private sessionView(s: ListenSession, post: Post) {
    const now = new Date();
    return {
      mode: 'ONE_LISTEN' as const,
      sessionId: s.id,
      durationMs: post.durationMs,
      positionMs: elapsedMs(s, now),
      playlistUrl: `/v1/playback/${s.id}/index.m3u8?t=${this.issueToken(s, post.durationMs ?? 0)}`,
      pauseWindowSeconds: RESUME_WINDOW_MS / 1000,
      heartbeatEverySeconds: Math.floor(STALE_MS / 3000),
    };
  }

  // ───────────────────────── entrega por fragmentos ─────────────────────────

  /** Lista HLS «viva»: solo anuncia los fragmentos que el ritmo real de escucha ya permite. */
  async playlist(sid: string, token: string | undefined) {
    const { s, post } = await this.deliverable(sid, token);
    const seg = post.segmentsMs;
    const elapsed = elapsedMs(s, new Date());
    const first = segmentAt(seg, elapsed);
    const last = lastAllowedSegment(seg, elapsed);
    const lines = [
      '#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...seg) / 1000)}`,
      `#EXT-X-MEDIA-SEQUENCE:${first}`,
    ];
    for (let i = first; i <= last; i++) {
      lines.push(`#EXTINF:${(seg[i] / 1000).toFixed(3)},`, `seg/${i}.ts?t=${token}`);
    }
    if (last === seg.length - 1) lines.push('#EXT-X-ENDLIST');
    return lines.join('\n') + '\n';
  }

  async segment(sid: string, token: string | undefined, n: number) {
    const { s, post } = await this.deliverable(sid, token);
    const seg = post.segmentsMs;
    if (!Number.isInteger(n) || n < 0 || n >= seg.length) throw new NotFoundException('Fragmento inexistente');
    const now = new Date();
    const elapsed = elapsedMs(s, now);
    if (n < firstAllowedSegment(seg, elapsed)) {
      throw new ForbiddenException(code('NO_REWIND', 'OneListen no permite volver atrás'));
    }
    const ahead = segmentStarts(seg)[n] - (elapsed + AHEAD_MS);
    if (ahead >= 0) {
      const wait = Math.max(1, Math.ceil(ahead / 1000) + 1);
      throw new HttpException(
        { ...code('TOO_EARLY', 'Ese fragmento aún no corresponde'), retryAfterSeconds: wait }, HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const base = post.audioKey!.replace(/\.m4a$/, '');
    const bytes = await this.storage.getBuffer(`${base}/seg_${String(n).padStart(3, '0')}.ts`);
    await this.prisma.listenSession.updateMany({
      where: { id: s.id, status: 'ACTIVE' }, data: { lastSeenAt: now, maxSegment: Math.max(s.maxSegment, n) },
    });
    return bytes;
  }

  /** Autoriza la entrega: credencial válida, sesión ACTIVA y del dispositivo que la tiene. Nunca entrega bytes si no. */
  private async deliverable(sid: string, token: string | undefined) {
    const claims = this.verify(token, sid);
    const { s, post } = await this.loadSettled(sid);
    if (s.userId !== claims.sub) throw new UnauthorizedException('Credencial de escucha no válida');
    if (s.status === 'CONSUMED') throw new ForbiddenException(code('ONE_LISTEN_CONSUMED', 'Ya escuchaste este audio'));
    if (s.status === 'EXPIRED') throw new ForbiddenException(code('ONE_LISTEN_EXPIRED', 'La escucha caducó'));
    if (s.deviceId !== claims.dev) throw new ConflictException(code('OTHER_DEVICE', 'La escucha continúa en otro dispositivo'));
    if (s.status !== 'ACTIVE') throw new ConflictException(code('PAUSED', 'La escucha está en pausa'));
    return { s, post };
  }

  // ───────────────────────── control de la sesión ─────────────────────────

  async heartbeat(userId: string, sid: string, dto: { deviceId: string; positionMs: number }) {
    const { s, post } = await this.ownSession(userId, sid);
    if (s.status === 'ACTIVE') {
      if (s.deviceId !== dto.deviceId) throw new ConflictException(code('OTHER_DEVICE', 'La escucha continúa en otro dispositivo'));
      // La posición declarada nunca supera lo que el servidor ya autorizó.
      const positionMs = Math.min(dto.positionMs, elapsedMs(s, new Date()) + AHEAD_MS, post.durationMs ?? 0);
      await this.prisma.listenSession.updateMany({ where: { id: sid, status: 'ACTIVE' }, data: { lastSeenAt: new Date(), positionMs } });
      await this.touchHistory(userId, post.id, positionMs, false);
    }
    return this.status(s);
  }

  async pause(userId: string, sid: string, dto: { deviceId: string }) {
    const { s, post } = await this.ownSession(userId, sid);
    if (s.status === 'ACTIVE') {
      if (s.deviceId !== dto.deviceId) throw new ConflictException(code('OTHER_DEVICE', 'La escucha continúa en otro dispositivo'));
      const now = new Date();
      const acc = elapsedMs(s, now);
      // Condicionada al estado y al instante de reanudación leídos: una pausa duplicada no suma dos veces.
      await this.prisma.listenSession.updateMany({
        where: { id: sid, status: 'ACTIVE', resumedAt: s.resumedAt },
        data: { status: 'PAUSED', accumulatedMs: acc, resumedAt: null, pausedAt: now, lastSeenAt: now },
      });
      await this.touchHistory(userId, post.id, acc, false);
    }
    return this.status((await this.ownSession(userId, sid)).s);
  }

  /** Cierre por parte de la app: solo consume si el tiempo real escuchado alcanza (casi) la duración. */
  async finish(userId: string, sid: string, dto: { deviceId: string }) {
    const { s, post } = await this.ownSession(userId, sid);
    if (s.status === 'CONSUMED') return this.status(s);
    if (s.status === 'EXPIRED') throw new ForbiddenException(code('ONE_LISTEN_EXPIRED', 'La escucha caducó'));
    if (s.deviceId !== dto.deviceId) throw new ConflictException(code('OTHER_DEVICE', 'La escucha continúa en otro dispositivo'));
    const now = new Date();
    const elapsed = elapsedMs(s, now);
    if (elapsed < (post.durationMs ?? 0) - FINISH_TOLERANCE_MS) {
      throw new ConflictException(code('NOT_FINISHED', 'Todavía no se ha escuchado completo'));
    }
    await this.prisma.listenSession.updateMany({
      where: { id: sid, status: { in: ['ACTIVE', 'PAUSED'] } },
      data: { status: 'CONSUMED', accumulatedMs: elapsed, resumedAt: null, consumedAt: now },
    });
    await this.touchHistory(userId, post.id, post.durationMs ?? 0, true);
    return this.status((await this.ownSession(userId, sid)).s);
  }

  /** Estado de escucha de una publicación para quien la ve (desbloqueada, en curso, consumida…). */
  async state(userId: string, postId: string) {
    const post = await this.prisma.post.findFirst({ where: { AND: [{ id: postId }, PostsService.visibleWhere(userId)] } });
    if (!post) throw new NotFoundException('Publicación no encontrada');
    if (post.listenMode === 'UNLIMITED' || post.authorId === userId) return { mode: 'UNLIMITED', status: 'AVAILABLE' };
    const found = await this.prisma.listenSession.findUnique({ where: { postId_userId: { postId, userId } } });
    if (!found) return { mode: 'ONE_LISTEN', status: 'AVAILABLE' };
    const s = await this.settled(found, post.durationMs ?? 0, new Date());
    return { mode: 'ONE_LISTEN', ...this.status(s), sessionId: s.id };
  }

  /** Historial propio. Los OneListen consumidos conservan sus metadatos, marcados como bloqueados. */
  async history(userId: string, limit?: number) {
    const take = Math.min(Math.max(Number(limit) || 30, 1), 50);
    const rows = await this.prisma.playHistory.findMany({
      where: { userId, post: PostsService.visibleWhere(userId) },
      orderBy: { lastPlayedAt: 'desc' }, take,
      include: { post: { select: { id: true, title: true, durationMs: true, listenMode: true, author: { select: { id: true, username: true, displayName: true } } } } },
    });
    const sessions = await this.prisma.listenSession.findMany({
      where: { userId, postId: { in: rows.map((r) => r.postId) } }, select: { postId: true, status: true },
    });
    const byPost = new Map(sessions.map((x) => [x.postId, x.status]));
    return {
      items: rows.map((r) => ({
        post: r.post, plays: r.plays, positionMs: r.positionMs, completed: r.completed, lastPlayedAt: r.lastPlayedAt,
        locked: r.post.listenMode === 'ONE_LISTEN' && ['CONSUMED', 'EXPIRED'].includes(byPost.get(r.postId) ?? ''),
      })),
    };
  }

  // ───────────────────────── utilidades ─────────────────────────

  private status(s: ListenSession) {
    return { status: s.status, elapsedMs: elapsedMs(s, new Date()) };
  }

  private async touchHistory(userId: string, postId: string, positionMs: number, completed: boolean) {
    await this.prisma.playHistory.updateMany({
      where: { userId, postId }, data: { positionMs, ...(completed ? { completed: true } : {}), lastPlayedAt: new Date() },
    });
  }

  /** Aplica las transiciones por tiempo y devuelve la sesión ya vigente. */
  private async settled(s: ListenSession, durationMs: number, now: Date): Promise<ListenSession> {
    const patch = settle(s, durationMs, now);
    if (!patch) return s;
    // Condicionado al estado leído: si otra petición ya la movió, se relee el resultado real.
    const res = await this.prisma.listenSession.updateMany({ where: { id: s.id, status: s.status }, data: patch });
    if (res.count === 1) return { ...s, ...patch } as ListenSession;
    return (await this.prisma.listenSession.findUnique({ where: { id: s.id } })) ?? s;
  }

  private async loadSettled(sid: string) {
    const found = await this.prisma.listenSession.findUnique({ where: { id: sid }, include: { post: true } });
    if (!found) throw new NotFoundException('Sesión no encontrada');
    const { post, ...session } = found;
    return { s: await this.settled(session, post.durationMs ?? 0, new Date()), post };
  }

  private async ownSession(userId: string, sid: string) {
    const r = await this.loadSettled(sid).catch(() => null);
    // Misma respuesta si no existe o es de otra persona.
    if (!r || r.s.userId !== userId) throw new NotFoundException('Sesión no encontrada');
    return r;
  }
}

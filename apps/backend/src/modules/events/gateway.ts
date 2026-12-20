import type { Server as HttpServer } from 'node:http';
import { Server as SocketServer } from 'socket.io';
import { z } from 'zod';
import { logger } from '../../lib/logger.js';
import type { AuthService } from '../auth/service.js';
import { readSessionCookie } from '../auth/http.js';
import { bus, type DomainEvent } from './bus.js';

const Room = z.object({ kind: z.enum(['subject', 'assessment']), id: z.string().uuid() });

export function initGateway(httpServer: HttpServer, auth: AuthService): SocketServer {
  const io = new SocketServer(httpServer, {
    path: '/socket.io', maxHttpBufferSize: 16_384,
    cors: { origin: new URL(auth.config.origin).origin, credentials: true },
    allowRequest: (req, callback) => callback(null, !req.headers.origin || req.headers.origin === new URL(auth.config.origin).origin),
  });

  async function canJoin(userId: string, room: z.infer<typeof Room>): Promise<boolean> {
    const subjectId = room.kind === 'subject' ? room.id
      : (await auth.db.assessment.findUnique({ where: { id: room.id }, select: { subjectId: true, status: true } }));
    const id = typeof subjectId === 'string' ? subjectId : subjectId?.subjectId;
    if (!id) return false;
    const member = await auth.db.subjectMember.findUnique({ where: { subjectId_userId: { subjectId: id, userId } } });
    return !!member && !(subjectId && typeof subjectId !== 'string' && subjectId.status === 'DRAFT' && member.role !== 'RESPONSIBLE');
  }

  io.use((socket, next) => {
    void auth.resolveSession(readSessionCookie(socket.handshake.headers.cookie, auth.config))
      .then((session) => {
        if (!session) { next(new Error('UNAUTHORIZED')); return; }
        socket.data.session = session;
        next();
      }).catch(() => next(new Error('UNAUTHORIZED')));
  });

  io.on('connection', (socket) => {
    const session = socket.data.session;
    void socket.join(`user:${session.userId}`);
    void socket.join(`session:${session.id}`);
    let timeout: ReturnType<typeof setTimeout>;
    const scheduleExpiry = () => {
      const remaining = session.expiresAt.getTime() - Date.now();
      if (remaining <= 0) { socket.disconnect(true); return; }
      timeout = setTimeout(scheduleExpiry, Math.min(remaining, 2_147_483_647));
      timeout.unref();
    };
    scheduleExpiry();
    socket.on('disconnect', () => clearTimeout(timeout));

    socket.on('join', (input: unknown, ack?: (result: unknown) => void) => {
      void (async () => {
        const room = Room.safeParse(input);
        const current = await auth.resolveSession(readSessionCookie(socket.handshake.headers.cookie, auth.config));
        if (!current) { socket.disconnect(true); return; }
        if (!room.success || !await canJoin(current.userId, room.data)) {
          if (typeof ack === 'function') ack({ ok: false, error: 'FORBIDDEN' });
          return;
        }
        await socket.join(`${room.data.kind}:${room.data.id}`);
        if (typeof ack === 'function') ack({ ok: true });
      })().catch(() => { if (typeof ack === 'function') ack({ ok: false, error: 'INTERNAL' }); });
    });
    socket.on('leave', (input: unknown) => {
      const room = Room.safeParse(input);
      if (room.success) void socket.leave(`${room.data.kind}:${room.data.id}`);
    });
  });

  const revoked = (id: string) => io.in(`session:${id}`).disconnectSockets(true);
  bus.on('session:revoked', revoked);

  async function deliver(event: DomainEvent): Promise<void> {
    let room: string;
    let userIds: string[] | undefined;
    let payload: unknown = event;
    if (event.type === 'assessment:status' || event.type === 'queue:changed') {
      room = `assessment:${event.assessmentId}`;
    } else if (event.type === 'entry:updated') {
      const entry = await auth.db.queueEntry.findUnique({ where: { id: event.entryId }, select: { userId: true } });
      if (!entry) return;
      userIds = [entry.userId]; room = `user:${entry.userId}`;
    } else if (event.type === 'swap:updated') {
      const entries = await auth.db.queueEntry.findMany({
        where: { id: { in: [event.requesterEntryId, event.targetEntryId] } }, select: { userId: true },
      });
      userIds = entries.map((entry) => entry.userId); room = '';
    } else if (event.type === 'notification:new') {
      userIds = [event.userId]; room = `user:${event.userId}`;
      payload = { id: event.notificationId };
    } else {
      userIds = [event.userId]; room = `user:${event.userId}`;
      payload = {};
    }
    for (const socket of io.sockets.sockets.values()) {
      if (userIds ? !userIds.includes(socket.data.session.userId) : !socket.rooms.has(room)) continue;
      const current = await auth.resolveSession(readSessionCookie(socket.handshake.headers.cookie, auth.config));
      if (!current) { socket.disconnect(true); continue; }
      if (!userIds && (event.type === 'assessment:status' || event.type === 'queue:changed')) {
        if (!await canJoin(current.userId, { kind: 'assessment', id: event.assessmentId })) {
          await socket.leave(room); continue;
        }
      }
      socket.emit(event.type, payload);
    }
  }
  const eventListener = (event: DomainEvent) => {
    void deliver(event).catch((err: unknown) => logger.error({ err }, 'socket: ошибка доставки события'));
  };
  bus.on('event', eventListener);
  io.engine.on('close', () => {
    bus.off('event', eventListener);
    bus.off('session:revoked', revoked);
  });
  return io;
}

// Original Socket.io workflow and event names, with server-side room authorization added.
const socketIo = require('socket.io');
const env = require('../config/env');

let io;
const socketMeta = new Map();
const room = id => `session:${id}`;          // participants and managers
const mgrRoom = id => `session-mgr:${id}`;   // creator / organization admins only

function initSocket(server) {
  io = socketIo(server, {
    cors: {
      origin: (origin, cb) => (env.originAllowed(origin) ? cb(null, true) : cb(new Error('Socket CORS: origin not allowed'))),
      methods: ['GET', 'POST'],
      credentials: true,
    },
    pingTimeout: 60000,
    pingInterval: 25000,
    transports: ['websocket', 'polling'],
    allowUpgrades: true,
    maxHttpBufferSize: 1e4,
  });

  // Required lazily to avoid a require cycle with the services that emit events.
  const { verifyToken, deviceKeyOf } = require('../middleware/auth');
  const access = require('../services/access');

  io.use(async (socket, next) => {
    try {
      const { user, session } = await verifyToken(socket.handshake.auth?.token || '');
      socket.userId = String(user._id);
      socket.jti = session.jti;
      socket.deviceKey = deviceKeyOf({ headers: { 'x-device-key': socket.handshake.auth?.deviceKey } });
      next();
    } catch {
      next(new Error('Invalid or expired token'));
    }
  });

  io.on('connection', socket => {
    socket.join(`user:${socket.userId}`);
    socket.join(`auth:${socket.jti}`);
    access.onSocketConnect(socket).catch(e => console.error('[Socket]', e.message));

    const guarded = (event, handler) => socket.on(event, async (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : '';
        reply(await handler(sessionId));
      } catch (e) {
        console.error('[Socket]', event, e.message);
        reply({ ok: false, message: 'Request failed' });
      }
    });
    const refuse = async sessionId => {
      await access.recordSocketDenial(socket, sessionId);
      socket.emit('error:unauthorized', { sessionId });
      return { ok: false, message: 'Not authorized for this session' };
    };

    guarded('teacher:join-session', async sessionId => {
      if (!(await access.canManage(socket.userId, sessionId))) return refuse(sessionId);
      socket.join(room(sessionId));
      socket.join(mgrRoom(sessionId));
      socketMeta.set(socket.id, { userId: socket.userId, role: 'creator', sessionId });
      return { ok: true };
    });

    guarded('student:join-session', async sessionId => {
      if (!(await access.isParticipant(socket.userId, sessionId))) return refuse(sessionId);
      socket.join(room(sessionId));
      socketMeta.set(socket.id, { userId: socket.userId, role: 'participant', sessionId });
      return { ok: true };
    });

    guarded('teacher:end-session', async sessionId => {
      if (!(await access.canManage(socket.userId, sessionId))) return refuse(sessionId);
      io.to(room(sessionId)).emit('session:ended', { sessionId });
      return { ok: true };
    });

    // Joins the organization security feed (administrators and analysts).
    socket.on('security:subscribe', async ({ orgId } = {}, ack) => {
      const ok = await access.canViewSecurity(socket.userId, orgId).catch(() => false);
      if (ok) socket.join(`security:${orgId}`);
      if (typeof ack === 'function') ack({ ok });
    });

    socket.on('disconnect', () => {
      socketMeta.delete(socket.id);
      access.onSocketDisconnect(socket).catch(e => console.error('[Socket]', e.message));
    });
  });

  return io;
}

const getIO = () => io;
const emitToUser = (userId, event, data) => io?.to(`user:${userId}`).emit(event, data);
const emitToManagers = (sessionId, event, data) => io?.to(mgrRoom(sessionId)).emit(event, data);
const emitSecurity = (orgId, event, data) => io?.to(`security:${orgId}`).emit(event, data);

function emitAttendanceUpdate(sessionId, data) {
  emitToManagers(sessionId, 'session:attendance-update', data);
}

// Managers receive the correct option (smart-board display); participants never do.
const withoutAnswer = d => ({ ...d, pattern: { options: d.pattern.options } });

function emitTokenRefresh(sessionId, data) {
  if (!io) return;
  emitToManagers(sessionId, 'session:token-refresh', data);
  io.to(room(sessionId)).except(mgrRoom(sessionId)).emit('session:token-refresh', withoutAnswer(data));
}

function emitNewSession(data, participantIds = []) {
  participantIds.forEach(id => emitToUser(id, 'session:new', withoutAnswer(data)));
}

function emitSessionEnded(sessionId, participantIds = []) {
  if (!io) return;
  let target = io.to(room(sessionId));
  participantIds.forEach(id => { target = target.to(`user:${id}`); });
  target.emit('session:ended', { sessionId });
}

const disconnectAuthSession = jti => io?.in(`auth:${jti}`).disconnectSockets(true);
const evictFromSession = (sessionId, userId) => io?.in(`user:${userId}`).socketsLeave([room(sessionId), mgrRoom(sessionId)]);

module.exports = {
  initSocket, getIO, emitAttendanceUpdate, emitTokenRefresh, emitNewSession, emitSessionEnded,
  emitToUser, emitToManagers, emitSecurity, disconnectAuthSession, evictFromSession,
};

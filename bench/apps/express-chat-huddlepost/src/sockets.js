import { Server } from 'socket.io';
import { socketUser } from './auth.js';
import { config } from './config.js';
import { isId, isMember, query } from './db.js';

let io;

export const announce = (roomId, event, payload) => io.to(`room:${roomId}`).emit(event, payload);
export const alertDesk = (report) => io.of('/desk').emit('report', report);

const safely = (handler) => async (input, reply) => {
  const answer = typeof reply === 'function' ? reply : () => {};
  try {
    answer(await handler(input ?? {}));
  } catch (error) {
    console.error(error);
    answer({ error: 'Something went wrong.' });
  }
};

function chat(socket) {
  const { user } = socket.data;

  socket.on('room:open', safely(async ({ roomId }) => {
    await socket.join(`room:${roomId}`);
    return { ok: true };
  }));

  socket.on('thread:open', safely(async ({ messageId }) => {
    if (!isId(messageId)) return { error: 'Unknown thread.' };
    const { rows } = await query('select room_id from messages where id = $1', [messageId]);
    if (!rows[0] || !(await isMember(user.id, rows[0].room_id))) return { error: 'Unknown thread.' };
    await socket.join(`thread:${messageId}`);
    return { ok: true };
  }));

  socket.on('message:send', safely(async ({ roomId, body }) => {
    const text = typeof body === 'string' ? body.trim().slice(0, 4000) : '';
    if (!text || !(await isMember(user.id, roomId))) return { error: 'You cannot post here.' };
    const { rows } = await query(
      'insert into messages (room_id, author_id, body) values ($1, $2, $3) returning id, body, created_at',
      [roomId, user.id, text],
    );
    announce(roomId, 'message:new', { ...rows[0], roomId, author: user.name });
    return { ok: true };
  }));
}

function presence(socket) {
  const { user } = socket.data;
  socket.on('typing', safely(async ({ roomId }) => {
    if (!(await isMember(user.id, roomId))) return { error: 'Unknown room.' };
    await socket.join(roomId);
    socket.to(roomId).emit('typing', { name: user.name });
    return { ok: true };
  }));
}

export function attachSockets(server) {
  io = new Server(server, { cors: { origin: config.publicUrl, credentials: true }, maxHttpBufferSize: 20_000 });
  io.use(socketUser);
  io.on('connection', chat);

  io.of('/presence').use(socketUser).on('connection', presence);
  io.of('/desk').on('connection', (socket) => socket.emit('ready', { since: new Date().toISOString() }));
}

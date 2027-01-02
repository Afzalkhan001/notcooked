// Chat and live servers that let anyone into any room.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { cleanupProjects, makeProject } from '../test-helpers.js';
import type { Rule } from './rule.js';
import { openSocket } from './sockets.js';

afterAll(cleanupProjects);

/** Lines that end in `BUG high` (or another severity) must be reported like that, and no others. */
async function check(files: Record<string, string>): Promise<void> {
  const root = makeProject(files);
  await indexProject(root);
  const found = await openSocket.run({ graph: await ProjectGraph.load(root), setting: {}, online: false } as unknown as Parameters<Rule['run']>[0]);
  const expected = Object.entries(files).flatMap(([file, text]) => text.split('\n').flatMap((l, i) => (/(?:\/\/|#) BUG \w+/.test(l) ? [`${file}:${i + 1} ${/BUG (\w+)/.exec(l)![1]}`] : [])));
  expect(found.map((f) => `${f.file}:${f.line} ${f.severity}`).sort()).toEqual(expected.sort());
}

const PKG = { 'package.json': '{ "name": "a", "dependencies": { "express": "5.0.0", "socket.io": "4.8.0", "ws": "8.0.0" } }' };
/** The rest of the app has accounts. */
const ACCOUNTS = {
  'src/login.js': `const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
exports.login = async (req, res) => {
  const user = await User.findOne({ email: req.body.email });
  if (!user || !(await bcrypt.compare(req.body.password, user.password))) return res.status(401).end();
  res.json({ token: jwt.sign({ id: user._id }, process.env.JWT_SECRET) });
};
`,
};
const PY = { 'requirements.txt': 'fastapi\nflask-socketio\n' };
const PY_ACCOUNTS = {
  'auth.py': `
import jwt
from fastapi import Depends, HTTPException
from fastapi.security import OAuth2PasswordBearer
oauth2 = OAuth2PasswordBearer(tokenUrl="login")
def get_current_user(token: str = Depends(oauth2)):
    try:
        return jwt.decode(token, SECRET, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(status_code=401)
`,
};

/** A chat server with Socket.IO. `first` runs before the events, `top` before the connection. */
const chat = (o: { top?: string; first?: string; join?: string; more?: Record<string, string>; accounts?: boolean }) =>
  check({
    ...PKG,
    ...(o.accounts === false ? {} : ACCOUNTS),
    'src/server.js': `const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: process.env.CLIENT_URL } });
${o.top ?? ''}
io.on('connection', (socket) => {
  ${o.first ?? "console.log('connected', socket.id);"}
${o.join ?? `  socket.on('join', (room) => { socket.join(room); });`}
  socket.on('message', ({ room, text }) => {
    io.to(room).emit('message', { text, from: socket.id });
  });
});
server.listen(3000);
`,
    ...o.more,
  });

describe('open-socket finds', () => {
  it('a Socket.IO chat without any check', async () => {
    await chat({ join: `  socket.on('join', (room) => {\n    socket.join(room); // BUG high\n  });` });
    await chat({ join: `  socket.on('joinChat', async ({ chatId, userId }) => {\n    socket.join(\`chat:\${chatId}\`); // BUG high\n    socket.emit('history', await Message.find({ chatId }));\n  });` });
  });

  it('a middleware that only asks for a name', () =>
    chat({
      top: `io.use((socket, next) => {
  const username = socket.handshake.auth.username;
  if (!username) return next(new Error('invalid username'));
  socket.username = username;
  next();
});`,
      join: `  socket.on('join', (room) => {\n    socket.join(room); // BUG high\n  });`,
    }));

  it('an app without accounts is less serious', () => chat({ accounts: false, join: `  socket.on('join', (room) => {\n    socket.join(room); // BUG medium\n  });` }));

  it('handlers in another file, and the id in the address', () =>
    check({
      ...PKG,
      ...ACCOUNTS,
      'src/index.ts': `
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { registerMessages } from './messages';
const server = createServer();
const io = new Server(server);
io.on('connection', (socket) => {
  const userId = socket.handshake.query.userId as string;
  if (userId) socket.join(userId); // BUG high
  registerMessages(io, socket);
});
server.listen(4000);
`,
      'src/messages.ts': `
import type { Server, Socket } from 'socket.io';
export function registerMessages(io: Server, socket: Socket) {
  socket.on('direct', (msg) => {
    io.to(msg.to).emit('direct', { from: msg.from, text: msg.text });
  });
}
`,
    }));

  it('everybody is signed in, but one event does not ask who belongs in the room', async () => {
    const top = `const { verifyToken } = require('./login');\nio.use((socket, next) => {\n  socket.user = verifyToken(socket.handshake.auth.token);\n  next(socket.user ? undefined : new Error('unauthorized'));\n});`;
    await chat({
      top,
      join: `  socket.on('project:watch', wrap(async ({ projectId }) => {
    socket.join('project-' + projectId); // BUG high
  }));
  socket.on('project:edit', wrap(async ({ projectId, change }) => {
    if (!(await hasAccess(socket.user.id, projectId))) return;
    socket.join('project-' + projectId);
    io.to('project-' + projectId).emit('change', change);
  }));`,
    });
    await chat({ top, join: `  socket.on('register', (userId) => {\n    socket.join(\`user:\${userId}\`); // BUG high\n  });` });
  });

  it('a namespace that the check of the main connection does not cover', () =>
    check({
      ...PKG,
      ...ACCOUNTS,
      'src/live.ts': `
import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import { server } from './http';
export const io = new Server(server);
io.use((socket, next) => {
  jwt.verify(socket.handshake.auth.token, process.env.JWT_SECRET!, (err) => next(err ?? undefined));
});
io.on('connection', (socket) => socket.emit('welcome'));
export const staff = io.of('/staff');
staff.on('connection', (socket) => { // BUG high
  console.log('staff screen', socket.id);
});
`,
      'src/orders.ts': `
import { staff } from './live';
export async function placed(order: Order) {
  await save(order);
  staff.emit('order', { id: order.id, address: order.address, phone: order.phone });
}
`,
    }));

  it('a plain WebSocket server with a list of clients', async () => {
    await check({
      ...PKG,
      ...ACCOUNTS,
      'server.js': `
import { WebSocketServer } from 'ws';
const wss = new WebSocketServer({ port: 8080 });
const clients = new Map();
wss.on('connection', (ws) => {
  let id;
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    if (msg.type === 'register') {
      id = msg.userId;
      clients.set(msg.userId, ws); // BUG high
    } else if (msg.type === 'message') {
      clients.get(msg.to)?.send(JSON.stringify({ from: id, text: msg.text }));
    }
  });
  ws.on('close', () => clients.delete(id));
});
`,
    });
    await check({
      ...PKG,
      ...ACCOUNTS,
      'server.ts': `
import { WebSocketServer, WebSocket } from 'ws';
import { server } from './http';
const rooms: Record<string, Set<WebSocket>> = {};
const wss = new WebSocketServer({ server });
function onConnection(socket: WebSocket) {
  socket.on('message', (data) => {
    const { action, roomId, text } = JSON.parse(data.toString());
    if (action === 'join') {
      rooms[roomId] ??= new Set(); // BUG high
      rooms[roomId].add(socket);
    }
    if (action === 'say') rooms[roomId]?.forEach((client) => client.send(text));
  });
}
wss.on('connection', onConnection);
`,
    });
  });

  it('FastAPI', async () => {
    await check({
      ...PY,
      ...PY_ACCOUNTS,
      'main.py': `
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from manager import manager
app = FastAPI()

@app.websocket("/ws/{room_id}/{user_id}")
async def chat(websocket: WebSocket, room_id: str, user_id: str):
    await manager.connect(websocket, room_id)  # BUG high
    try:
        while True:
            data = await websocket.receive_text()
            await manager.broadcast(room_id, f"{user_id}: {data}")
    except WebSocketDisconnect:
        manager.disconnect(websocket, room_id)
`,
    });
    await check({
      ...PY,
      ...PY_ACCOUNTS,
      'app/routers/live.py': `
from fastapi import APIRouter, WebSocket
router = APIRouter(prefix="/notifications")
connections: dict[int, WebSocket] = {}

@router.websocket("/{user_id}")
async def notifications(websocket: WebSocket, user_id: int):
    await websocket.accept()
    connections[user_id] = websocket  # BUG high
    while True:
        await websocket.receive_text()
`,
    });
  });

  it('FastAPI: one route checks, the one below it does not', () =>
    check({
      ...PY,
      ...PY_ACCOUNTS,
      'kitchen.py': `
from fastapi import APIRouter, WebSocket
from auth import decode_token
from hub import hub
router = APIRouter()

@router.websocket("/tables/{table_id}/bill")
async def bill(ws: WebSocket, table_id: int, token: str):
    guest = decode_token(token)
    if guest is None or guest["table"] != table_id:
        await ws.close(code=1008)
        return
    await hub.listen(f"bill:{table_id}", ws)

@router.websocket("/kitchens/{kitchen_id}")
async def kitchen(ws: WebSocket, kitchen_id: int):
    await ws.accept()
    await hub.listen(f"kitchen:{kitchen_id}", ws)  # BUG high

@router.websocket("/menu/{kitchen_id}")
async def menu(ws: WebSocket, kitchen_id: int):
    await ws.accept()
    await hub.listen(f"menu:{kitchen_id}", ws)
`,
    }));

  it('Flask-SocketIO', () =>
    check({
      ...PY,
      ...PY_ACCOUNTS,
      'app.py': `
from flask import Flask
from flask_socketio import SocketIO, emit, join_room
app = Flask(__name__)
socketio = SocketIO(app, cors_allowed_origins="*")

@socketio.on("join")
def on_join(data):
    join_room(data["room"])  # BUG high
    emit("status", {"msg": data["username"] + " joined"}, to=data["room"])

@socketio.on("message")
def on_message(data):
    emit("message", data, to=data["room"])
`,
    }));
});

describe('open-socket is quiet when', () => {
  it('the connection is checked', async () => {
    await chat({
      top: `io.use((socket, next) => {
  try {
    socket.user = jwt.verify(socket.handshake.auth.token, process.env.JWT_SECRET);
    next();
  } catch {
    next(new Error('unauthorized'));
  }
});`,
    });
    await chat({ top: `const { socketAuth } = require('./socket-auth');\nio.use(socketAuth);`, more: { 'src/socket-auth.js': `const { getSession } = require('./session');\nexports.socketAuth = async (socket, next) => {\n  const session = await getSession(socket.request);\n  if (!session) return next(new Error('unauthorized'));\n  socket.data.userId = session.userId;\n  next();\n};\n` } });
    await chat({ top: `const wrap = (m) => (socket, next) => m(socket.request, {}, next);\nio.use(wrap(sessionMiddleware));\nio.use(wrap(passport.session()));` });
    await chat({ first: `const user = await userFromToken(socket.handshake.auth.token);\n  if (!user) return socket.disconnect(true);` });
  });

  it('everybody is signed in, and each event asks in its own way or is for everybody', () =>
    chat({
      top: `const { verifyToken } = require('./login');\nio.use((socket, next) => {\n  socket.user = verifyToken(socket.handshake.auth.token);\n  next(socket.user ? undefined : new Error('unauthorized'));\n});`,
      join: `  const onlyMembers = (run) => async (data) => ((await isMember(socket.user.id, data.room)) ? run(data) : undefined);
  socket.on('room:open', onlyMembers(({ room }) => {
    socket.join(room);
  }));
  socket.on('chat:open', async ({ chatId }) => {
    const found = await Chat.findOne({ _id: chatId, people: socket.user.id });
    if (!found) return;
    socket.join('chat:' + chatId);
  });
  socket.on('inbox:open', ({ userId }) => {
    if (userId !== socket.user.id) return;
    socket.join(\`user:\${userId}\`);
  });
  socket.on('thread:open', async ({ threadId }) => {
    const thread = await loadThread(threadId, socket.user);
    if (thread) socket.join('thread:' + thread.id);
  });
  socket.on('channel:public', ({ channel }) => {
    socket.join(\`public:\${channel}\`);
  });`,
    }));

  it('the namespace has a check of its own, gets it from a helper, or is for everybody', async () => {
    const live = (rest: string) =>
      check({
        ...PKG,
        ...ACCOUNTS,
        'src/live.ts': `
import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import { server } from './http';
const signedIn = (socket, next) => {
  jwt.verify(socket.handshake.auth.token, process.env.JWT_SECRET!, (err) => next(err ?? undefined));
};
export const io = new Server(server);
io.use(signedIn);
io.on('connection', (socket) => socket.emit('welcome'));
${rest}
export const placed = (order: Order) => io.of('/staff').emit('order', { id: order.id, address: order.address });
export const opened = (shop: Shop) => io.of('/status').emit('open', { open: shop.open });
`,
      });
    await live(`io.of('/staff').use(signedIn).on('connection', (socket) => console.log(socket.id));`);
    await live(`const staff = io.of('/staff');\nstaff.use(signedIn);\nstaff.on('connection', (socket) => console.log(socket.id));`);
    await live(`function guard(part) {\n  part.use(signedIn);\n}\nguard(io.of('/staff'));\nio.of('/staff').on('connection', (socket) => console.log(socket.id));`);
    await live(`io.of('/status').on('connection', (socket) => console.log(socket.id));`);
  });

  it('each event brings a token', () => chat({ join: `  socket.on('join', async ({ room, token }) => {\n    const user = jwt.verify(token, process.env.JWT_SECRET);\n    socket.join(room);\n  });` }));

  it('only members get in', () =>
    chat({
      join: `  socket.on('join', async ({ room, userId }, done) => {
    const member = await Member.findOne({ room, user: userId });
    if (!member) return done({ error: 'Not a member' });
    socket.join(room);
  });`,
    }));

  it('a plain server checks the upgrade or the client', async () => {
    const body = `
wss.on('connection', (ws, req) => {
  ws.on('message', (raw) => {
    const { room, text } = JSON.parse(raw);
    for (const c of rooms.get(room) ?? []) c.send(text);
  });
});
`;
    await check({
      ...PKG,
      ...ACCOUNTS,
      'a.js': `import { WebSocketServer } from 'ws';
import { server } from './http.js';
import { verifySession } from './session.js';
const rooms = new Map();
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', async (req, socket, head) => {
  const session = await verifySession(req.headers.cookie);
  if (!session) {
    socket.write('HTTP/1.1 401 Unauthorized\\r\\n\\r\\n');
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});
${body}`,
    });
    await check({
      ...PKG,
      ...ACCOUNTS,
      'b.js': `const WebSocket = require('ws');
const jwt = require('jsonwebtoken');
const rooms = new Map();
const wss = new WebSocket.Server({
  port: 8080,
  verifyClient: ({ req }, done) => {
    jwt.verify(new URL(req.url, 'http://x').searchParams.get('token'), process.env.JWT_SECRET, (err) => done(!err, 401));
  },
});
${body}`,
    });
  });

  it('everybody gets the same public data', async () => {
    await check({
      ...PKG,
      ...ACCOUNTS,
      'src/prices.ts': `
import { Server } from 'socket.io';
import { feed } from './feed';
const io = new Server(3001);
io.on('connection', (socket) => {
  socket.emit('hello', { time: Date.now() });
  socket.on('subscribe', (symbol: string) => {
    socket.join(\`ticker:\${symbol}\`);
  });
});
feed.on('tick', (t) => io.to(\`ticker:\${t.symbol}\`).emit('tick', t));
`,
      'src/wall.js': `
const { WebSocketServer } = require('ws');
const wss = new WebSocketServer({ port: 9000 });
wss.on('connection', (ws) => {
  ws.on('message', (m) => wss.clients.forEach((c) => c.send(m.toString())));
});
`,
    });
  });

  it('the rooms are made by the server, or there is a fixed list of them', async () => {
    await check({
      ...PKG,
      ...ACCOUNTS,
      'src/support.js': `
const { Server } = require('socket.io');
const { randomUUID } = require('crypto');
const io = new Server(3000);
io.on('connection', (socket) => {
  const room = randomUUID();
  socket.join(room);
  socket.on('message', (text) => io.to(room).emit('message', text));
});
`,
      'src/lobby.js': `
const { Server } = require('socket.io');
const ROOMS = ['general', 'random', 'help'];
const io = new Server(3002);
io.on('connection', (socket) => {
  socket.on('join', (name) => {
    if (!ROOMS.includes(name)) return;
    socket.join(name);
    io.to(name).emit('joined', socket.id);
  });
});
`,
    });
  });

  it('it is a game without accounts', () =>
    check({
      ...PKG,
      'server.js': `
const { Server } = require('socket.io');
const io = new Server(3000);
const games = {};
io.on('connection', (socket) => {
  socket.on('joinGame', ({ gameId, playerName }) => {
    socket.join(gameId);
    games[gameId].players.push({ id: socket.id, name: playerName });
    io.to(gameId).emit('players', games[gameId].players);
  });
  socket.on('move', ({ gameId, cell }) => io.to(gameId).emit('move', cell));
});
`,
    }));

  it('Python checks, or has nobody to choose', async () => {
    await check({
      ...PY,
      ...PY_ACCOUNTS,
      'main.py': `
from fastapi import FastAPI, WebSocket, Depends, Query, status
from auth import decode_token, ws_user
from manager import manager
app = FastAPI()

@app.websocket("/ws/{room_id}")
async def chat(websocket: WebSocket, room_id: str, token: str = Query(...)):
    user = decode_token(token)
    if user is None:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    await manager.connect(websocket, room_id)

@app.websocket("/inbox/{user_id}")
async def inbox(websocket: WebSocket, user_id: int, user=Depends(ws_user)):
    await manager.connect(websocket, user_id)

@app.websocket("/wall/{client_id}")
async def wall(websocket: WebSocket, client_id: int):
    await manager.connect(websocket)
    while True:
        data = await websocket.receive_text()
        await manager.broadcast(f"Client #{client_id} says: {data}")

@app.websocket("/prices/{symbol}")
async def prices(websocket: WebSocket, symbol: str):
    await manager.subscribe(websocket, symbol)
`,
    });
    await check({
      ...PY,
      ...PY_ACCOUNTS,
      'app.py': `
from flask import Flask
from flask_login import current_user
from flask_socketio import SocketIO, join_room, disconnect
app = Flask(__name__)
socketio = SocketIO(app)

@socketio.on("connect")
def on_connect():
    if not current_user.is_authenticated:
        return False

@socketio.on("join")
def on_join(data):
    join_room(data["room"])
`,
    });
  });

  it('the code is the page, not the server', () =>
    check({
      'package.json': '{ "name": "a", "dependencies": { "react": "19.0.0", "socket.io-client": "4.8.0" } }',
      'src/Chat.tsx': `
import { io } from 'socket.io-client';
import { useEffect } from 'react';
const socket = io(import.meta.env.VITE_API);
export function Chat({ room }: { room: string }) {
  useEffect(() => {
    socket.emit('join', room);
    socket.on('message', (m) => console.log(m));
  }, [room]);
  return <div />;
}
`,
    }));
});

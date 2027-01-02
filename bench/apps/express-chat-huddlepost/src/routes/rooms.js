import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { requireUser } from '../auth.js';
import { inTransaction, isId, isMember, query } from '../db.js';
import { sendRoomInvite } from '../mail.js';
import { alertDesk, announce } from '../sockets.js';

export const roomRoutes = Router();

roomRoutes.use(requireUser);

roomRoutes.param('roomId', async (req, res, next, roomId) => {
  if (!(await isMember(req.user.id, roomId))) return res.status(404).json({ error: 'Room not found.' });
  next();
});

const newRoom = z.object({ teamId: z.uuid(), name: z.string().trim().min(1).max(60) });

roomRoutes.post('/rooms', async (req, res) => {
  const input = newRoom.parse(req.body);
  const team = await query('select 1 from teams where id = $1 and owner_id = $2', [input.teamId, req.user.id]);
  if (team.rowCount === 0) return res.status(404).json({ error: 'Team not found.' });
  const room = await inTransaction(async (client) => {
    const { rows } = await client.query('insert into rooms (team_id, name) values ($1, $2) returning id, name', [
      input.teamId,
      input.name,
    ]);
    await client.query('insert into room_members (room_id, user_id) values ($1, $2)', [rows[0].id, req.user.id]);
    return rows[0];
  });
  res.status(201).json(room);
});

roomRoutes.get('/rooms/:roomId/messages', async (req, res) => {
  const { author, since } = req.query;
  const values = [req.params.roomId];
  const where = ['m.room_id = $1'];
  if (isId(author)) {
    values.push(author);
    where.push(`m.author_id = $${values.length}`);
  }
  if (since) where.push(`m.created_at >= '${since}'`);

  const { rows } = await query(
    `select m.id, m.body, m.created_at, u.name as author
       from messages m join users u on u.id = m.author_id
      where ${where.join(' and ')}
      order by m.created_at desc limit 100`,
    values,
  );
  res.json(rows);
});

const memberOrder = new Map([
  ['name', 'u.name asc'],
  ['newest', 'rm.joined_at desc'],
]);

roomRoutes.get('/rooms/:roomId/members', async (req, res) => {
  const order = memberOrder.get(req.query.sort) ?? 'u.name asc';
  const { rows } = await query(
    `select u.id, u.name, rm.joined_at from room_members rm join users u on u.id = rm.user_id
      where rm.room_id = $1 order by ${order} limit 500`,
    [req.params.roomId],
  );
  res.json(rows);
});

const inviteLimit = rateLimit({ windowMs: 3_600_000, limit: 40 });

roomRoutes.post('/rooms/:roomId/members', inviteLimit, async (req, res) => {
  const input = z.object({ email: z.email() }).parse(req.body);
  const room = await query('select id, name from rooms where id = $1', [req.params.roomId]);
  const person = await query('select id, email, name from users where email = $1', [input.email.toLowerCase()]);
  if (person.rows[0]) {
    const added = await query(
      'insert into room_members (room_id, user_id) values ($1, $2) on conflict do nothing',
      [req.params.roomId, person.rows[0].id],
    );
    if (added.rowCount === 1) {
      await sendRoomInvite(person.rows[0].email, req.user, room.rows[0]);
      announce(req.params.roomId, 'member:new', { name: person.rows[0].name });
    }
  }
  res.status(202).json({ ok: true });
});

const reportLimit = rateLimit({ windowMs: 3_600_000, limit: 20 });

roomRoutes.post('/messages/:messageId/reports', reportLimit, async (req, res) => {
  const { messageId } = req.params;
  const input = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
  if (!isId(messageId)) return res.status(404).json({ error: 'Message not found.' });
  const { rows } = await query(
    `select m.id, m.room_id, m.body, u.name as author, u.email as author_email
       from messages m join users u on u.id = m.author_id where m.id = $1`,
    [messageId],
  );
  if (!rows[0] || !(await isMember(req.user.id, rows[0].room_id))) {
    return res.status(404).json({ error: 'Message not found.' });
  }
  const saved = await query(
    'insert into reports (message_id, reporter_id, reason) values ($1, $2, $3) on conflict do nothing',
    [messageId, req.user.id, input.reason],
  );
  if (saved.rowCount === 1) alertDesk({ ...rows[0], reason: input.reason, reporter: req.user.name });
  res.status(202).json({ ok: true });
});

import nodemailer from 'nodemailer';
import { config } from './config.js';

const transport = nodemailer.createTransport(config.mail.url);

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value) => String(value).replace(/[&<>"']/g, (char) => entities[char]);

const send = (to, subject, html) => transport.sendMail({ from: config.mail.from, to, subject, html });

export function sendResetMail(user, token) {
  const link = new URL('/reset', config.publicUrl);
  link.hash = token;
  return send(
    user.email,
    'Choose a new password',
    `<p>Hello ${esc(user.name)},</p><p><a href="${link}">Choose a new password</a>. The link works for 30 minutes.</p>`,
  );
}

export function sendRoomInvite(email, inviter, room) {
  const link = new URL(`/rooms/${room.id}`, config.publicUrl);
  return send(
    email,
    'You were added to a room',
    `<p>${esc(inviter.name)} added you to <strong>${esc(room.name)}</strong>.</p><p><a href="${link}">Open it</a></p>`,
  );
}

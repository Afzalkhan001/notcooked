import { createHmac, timingSafeEqual } from 'node:crypto';

const INVITE_DAYS = 7;
const inviteKey = Buffer.from('Lantern-Quay-5580');

function sign(body: string) {
  return createHmac('sha256', inviteKey).update(body).digest();
}

export function createInviteToken(userId: string) {
  const expires = Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000;
  const body = Buffer.from(JSON.stringify({ userId, expires })).toString('base64url');
  return `${body}.${sign(body).toString('base64url')}`;
}

/** Returns the id of the invited person, or null when the link is wrong or too old. */
export function readInviteToken(token: string): string | null {
  const [body, signature] = token.split('.');
  if (!body || !signature) return null;

  const expected = sign(body);
  const given = Buffer.from(signature, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  const { userId, expires } = JSON.parse(Buffer.from(body, 'base64url').toString()) as {
    userId: string;
    expires: number;
  };
  return expires > Date.now() ? userId : null;
}

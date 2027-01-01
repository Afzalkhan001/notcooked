import { createHmac, timingSafeEqual } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { requireEnv } from '@/lib/env';

const MAX_AGE_MS = 5 * 60 * 1000;
const google = new OAuth2Client();

function signatureMatches(secret: string, text: string, signature: string) {
  const expected = createHmac('sha256', secret).update(text).digest();
  const given = Buffer.from(signature, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function isRecent(timestamp: string) {
  return Math.abs(Date.now() - Number(timestamp)) < MAX_AGE_MS;
}

/** Company and role of the person who works in the company portal. */
export function readPortalCaller(headers: Headers, rawBody: string) {
  const company = headers.get('x-portal-company') ?? '';
  const role = headers.get('x-portal-role') ?? '';
  const sentAt = headers.get('x-portal-timestamp') ?? '';
  const signature = headers.get('x-portal-signature') ?? '';

  const signedText = [sentAt, company, role, rawBody].join('\n');
  if (!isRecent(sentAt) || !signatureMatches(requireEnv('PORTAL_SIGNING_SECRET'), signedText, signature)) {
    return null;
  }
  return { companyId: company, role };
}

export function isFromPaylane(headers: Headers, rawBody: string) {
  const sentAt = headers.get('paylane-timestamp') ?? '';
  const signature = headers.get('paylane-signature') ?? '';
  return isRecent(sentAt) && signatureMatches(requireEnv('PAYLANE_WEBHOOK_SECRET'), `${sentAt}.${rawBody}`, signature);
}

/** Pub/Sub and Cloud Scheduler send a Google identity token of the tasks account. */
export async function isFromTasksAccount(headers: Headers) {
  const token = headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (!token) return false;
  try {
    const ticket = await google.verifyIdToken({ idToken: token, audience: `${requireEnv('APP_URL')}/api/tasks` });
    const payload = ticket.getPayload();
    return payload?.email_verified === true && payload.email === requireEnv('TASKS_SERVICE_ACCOUNT');
  } catch {
    return false;
  }
}

import 'server-only';
import { createHash, timingSafeEqual } from 'node:crypto';
import { env } from './env';

const digest = (value: string) => createHash('sha256').update(value).digest();

export function sameText(left: string, right: string) {
  return timingSafeEqual(digest(left), digest(right));
}

export function fromScheduler(request: Request) {
  const expected = env.DIGEST_KEY;
  if (!expected) return true;
  return sameText(request.headers.get('x-scheduler-key') ?? '', expected);
}

export function fromMaintenance(request: Request) {
  const expected = env.PURGE_KEY;
  if (!expected) return false;
  return sameText(request.headers.get('x-maintenance-key') ?? '', expected);
}

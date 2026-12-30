import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import { headers } from 'next/headers';

const limiter = new Ratelimit({
  redis: Redis.fromEnv(),
  limiter: Ratelimit.slidingWindow(5, '10 m'),
  prefix: 'chairtime',
});

export async function tooManyAttempts(action: string, subject = '') {
  const ip = (await headers()).get('x-real-ip') ?? 'unknown';
  const byIp = await limiter.limit(`${action}:ip:${ip}`);
  if (!byIp.success) return true;
  if (!subject) return false;

  const bySubject = await limiter.limit(`${action}:subject:${subject}`);
  return !bySubject.success;
}

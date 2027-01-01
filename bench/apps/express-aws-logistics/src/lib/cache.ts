import Redis from 'ioredis';
import { config } from '../config';

export const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });

export async function cached<T>(key: string, seconds: number, load: () => Promise<T>): Promise<T> {
  const hit = await redis.get(key);
  if (hit !== null) return JSON.parse(hit) as T;

  const value = await load();
  await redis.set(key, JSON.stringify(value), 'EX', seconds);
  return value;
}

export async function forget(key: string): Promise<void> {
  await redis.del(key);
}

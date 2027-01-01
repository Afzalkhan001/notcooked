import { prisma } from '@/lib/db';

/** Counts one hit for the key and says whether it is still inside the limit. */
export async function withinLimit(key: string, limit: number, windowSeconds: number) {
  const resetAt = new Date(Date.now() + windowSeconds * 1000);
  const [row] = await prisma.$queryRaw<{ hits: number }[]>`
    INSERT INTO "RateLimit" ("key", "hits", "resetAt")
    VALUES (${key}, 1, ${resetAt})
    ON CONFLICT ("key") DO UPDATE SET
      "hits" = CASE WHEN "RateLimit"."resetAt" < now() THEN 1 ELSE "RateLimit"."hits" + 1 END,
      "resetAt" = CASE WHEN "RateLimit"."resetAt" < now() THEN EXCLUDED."resetAt" ELSE "RateLimit"."resetAt" END
    RETURNING "hits"`;
  return row.hits <= limit;
}

/** The load balancer adds the visitor's address and its own address at the end of the list. */
export function clientIp(request: Request) {
  const addresses = (request.headers.get('x-forwarded-for') ?? '').split(',').map((part) => part.trim());
  return addresses.at(-2) || addresses.at(-1) || 'unknown';
}

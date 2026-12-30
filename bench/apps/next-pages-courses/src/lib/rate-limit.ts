import type { NextApiRequest, NextApiResponse } from "next";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

const limiter = new Ratelimit({
  redis: Redis.fromEnv(),
  limiter: Ratelimit.slidingWindow(8, "10 m"),
});

export async function tooManyRequests(req: NextApiRequest, res: NextApiResponse, bucket: string) {
  const ip = req.socket.remoteAddress ?? "unknown";
  const { success } = await limiter.limit(`${bucket}:${ip}`);
  if (!success) {
    res.status(429).json({ error: "Too many attempts, please wait a few minutes" });
  }
  return !success;
}

import { getSessionUser, unauthorized } from "@/lib/auth";
import { openai, TEXT_MODEL } from "@/lib/ai";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

const captionLimiter = new Ratelimit({
  redis: Redis.fromEnv(),
  limiter: Ratelimit.slidingWindow(20, "1 h"),
  prefix: "lumen:captions",
});

export async function POST(request: Request) {
  const { user } = await getSessionUser();
  if (!user) return unauthorized();

  const { success } = await captionLimiter.limit(user.id);
  if (!success) return Response.json({ error: "Slow down a little." }, { status: 429 });

  const { description } = await request.json();
  const completion = await openai.chat.completions.create({
    model: TEXT_MODEL,
    max_tokens: 120,
    messages: [{ role: "user", content: `Write three short captions for: ${String(description).slice(0, 500)}` }],
  });

  return Response.json({ captions: completion.choices[0]?.message.content?.split("\n").filter(Boolean) ?? [] });
}

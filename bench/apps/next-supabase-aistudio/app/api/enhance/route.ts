import { getSessionUser, unauthorized } from "@/lib/auth";
import { openai, TEXT_MODEL } from "@/lib/ai";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const { user } = await getSessionUser();
  if (!user) return unauthorized();

  const { prompt } = (await request.json()) as { prompt?: string };
  if (!prompt) return Response.json({ error: "prompt is required" }, { status: 400 });

  const completion = await openai.chat.completions.create({
    model: TEXT_MODEL,
    messages: [
      { role: "system", content: "Rewrite the user's idea as a vivid image prompt. Return only the prompt." },
      { role: "user", content: prompt },
    ],
  });

  return Response.json({ prompt: completion.choices[0]?.message.content ?? prompt });
}

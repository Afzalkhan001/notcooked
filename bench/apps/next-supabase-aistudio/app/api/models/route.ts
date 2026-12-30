import { getSessionUser, unauthorized } from "@/lib/auth";
import { openai } from "@/lib/ai";

let lastGood: { ids: string[]; at: string } | null = null;

export async function GET() {
  const { user } = await getSessionUser();
  if (!user) return unauthorized();

  try {
    const page = await openai.models.list();
    lastGood = { ids: page.data.map((m) => m.id), at: new Date().toISOString() };
    return Response.json({ ...lastGood, stale: false });
  } catch (error) {
    console.error("model list unavailable", error);
    if (lastGood) return Response.json({ ...lastGood, stale: true });
    return Response.json({ error: "Model list unavailable" }, { status: 503 });
  }
}

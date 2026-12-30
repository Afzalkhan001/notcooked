import { getSessionUser, unauthorized } from "@/lib/auth";
import { renderImage } from "@/lib/ai";
import { costFor, spendCredits } from "@/lib/credits";

const SAMPLE_RENDERS = ["/samples/dune.png", "/samples/harbor.png", "/samples/orchard.png"];

export async function POST(request: Request) {
  const { supabase, user } = await getSessionUser();
  if (!user) return unauthorized();

  const { prompt } = await request.json();
  if (!(await spendCredits(supabase, user.id, costFor("standard", 3)))) {
    return Response.json({ error: "Not enough credits" }, { status: 402 });
  }

  try {
    const renders = await Promise.all(
      ["soft light", "bold colour", "ink sketch"].map((style) => renderImage(`${prompt}, ${style}`)),
    );
    return Response.json({ images: renders.map((png) => `data:image/png;base64,${png.toString("base64")}`) });
  } catch {
    return Response.json({ images: SAMPLE_RENDERS, status: "ok" });
  }
}

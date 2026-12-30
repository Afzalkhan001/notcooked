import { z } from "zod";
import { getSessionUser, unauthorized } from "@/lib/auth";
import { renderImage } from "@/lib/ai";
import { costFor, spendCredits } from "@/lib/credits";
import { moderatePrompt } from "@/lib/moderation";
import { createAdminClient } from "@/lib/supabase/admin";

const Body = z.object({
  prompt: z.string().min(3),
  quality: z.enum(["standard", "wide"]).default("standard"),
});

export async function POST(request: Request) {
  const { supabase, user } = await getSessionUser();
  if (!user) return unauthorized();

  const parsed = Body.safeParse(await request.json());
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  const { prompt, quality } = parsed.data;

  const verdict = await moderatePrompt(prompt);
  if (!verdict.allowed) return Response.json({ error: verdict.reason }, { status: 422 });

  const cost = costFor(quality);
  if (!(await spendCredits(supabase, user.id, cost))) {
    return Response.json({ error: "Not enough credits" }, { status: 402 });
  }

  try {
    const png = await renderImage(prompt, quality === "wide" ? "1792x1024" : "1024x1024");
    const path = `${user.id}/${crypto.randomUUID()}.png`;
    const upload = await supabase.storage.from("renders").upload(path, png, { contentType: "image/png" });
    if (upload.error) throw upload.error;

    const saved = await supabase.from("generations").insert({ user_id: user.id, prompt, storage_path: path });
    if (saved.error) throw saved.error;
    const { data } = await supabase.storage.from("renders").createSignedUrl(path, 3600);
    return Response.json({ url: data?.signedUrl });
  } catch (error) {
    console.error("generation failed", error);
    await createAdminClient().rpc("refund_credits", { p_user: user.id, p_amount: cost });
    return Response.json({ error: "Generation failed, your credits were returned." }, { status: 502 });
  }
}

import { getSessionUser, unauthorized } from "@/lib/auth";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { supabase, user } = await getSessionUser();
  if (!user) return unauthorized();

  const { id } = await params;
  const { data: items, error } = await supabase
    .from("generations")
    .select("id")
    .eq("project_id", id)
    .eq("user_id", user.id);
  if (error) return Response.json({ error: "Could not load project" }, { status: 500 });

  const results = await Promise.all(
    (items ?? []).map(async (item) => {
      const { error } = await supabase.from("generations").update({ archived: true }).eq("id", item.id);
      return !error;
    }),
  );

  if (results.includes(false)) return Response.json({ error: "Some items were not archived" }, { status: 500 });
  return Response.json({ archived: results.length });
}

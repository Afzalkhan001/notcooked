import { getSessionUser, unauthorized } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { supabase, user } = await getSessionUser();
  if (!user) return unauthorized();

  const { id } = await params;
  const { data: project } = await supabase
    .from("projects")
    .select("id, title")
    .eq("id", id)
    .eq("owner_id", user.id)
    .single();
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });

  const { data: generations } = await supabase
    .from("generations")
    .select("id, storage_path")
    .eq("project_id", project.id)
    .eq("user_id", user.id);

  const admin = createAdminClient();
  const exported: string[] = [];

  generations?.forEach(async (item) => {
    if (!item.storage_path.startsWith(`${user.id}/`)) return;
    const target = `${user.id}/exports/${project.id}/${item.id}.png`;
    const { error } = await admin.storage.from("renders").copy(item.storage_path, target);
    if (!error) exported.push(target);
  });

  return Response.json({ ok: true, exported });
}

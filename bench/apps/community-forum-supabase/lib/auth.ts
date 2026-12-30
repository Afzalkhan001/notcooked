import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export async function requireUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  return { supabase, user };
}

export async function requireModerator() {
  const { supabase, user } = await requireUser();
  const { data: isModerator } = await supabase.rpc("is_moderator");
  if (isModerator !== true) redirect("/");
  return { supabase, user };
}

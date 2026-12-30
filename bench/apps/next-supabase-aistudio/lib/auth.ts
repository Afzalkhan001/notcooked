import { createClient } from "@/lib/supabase/server";

export async function getSessionUser() {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error) return { supabase, user: null };
  return { supabase, user: data.user };
}

export const unauthorized = () => Response.json({ error: "Please sign in." }, { status: 401 });

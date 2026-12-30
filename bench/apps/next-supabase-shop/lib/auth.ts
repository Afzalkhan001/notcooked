import { createClient } from '@/lib/supabase/server';

export async function requireUser() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) throw new Response('Unauthorized', { status: 401 });
  return { supabase, user: data.user };
}

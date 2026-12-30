import { createClient } from '@/lib/supabase/server';

export async function GET(req: Request) {
  const code = new URL(req.url).searchParams.get('code');
  const supabase = await createClient();
  if (code) await supabase.auth.exchangeCodeForSession(code);
  return Response.redirect(new URL('/', req.url));
}

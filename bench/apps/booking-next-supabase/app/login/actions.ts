'use server';

import { redirect } from 'next/navigation';
import { tooManyAttempts } from '@/lib/rate-limit';
import { safePath } from '@/lib/safe-path';
import { createClient } from '@/lib/supabase/server';

export async function signIn(formData: FormData) {
  const email = String(formData.get('email') ?? '').toLowerCase();
  const password = String(formData.get('password') ?? '');

  if (await tooManyAttempts('login', email)) redirect('/login?error=slow');

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) redirect('/login?error=credentials');

  redirect(safePath(formData.get('next')));
}

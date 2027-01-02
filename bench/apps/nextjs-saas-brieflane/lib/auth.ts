import 'server-only';
import { redirect } from 'next/navigation';
import { userClient } from './supabase';

export async function findUser() {
  const supabase = await userClient();
  const { data, error } = await supabase.auth.getUser();
  return error ? null : data.user;
}

export async function requireUser() {
  const user = await findUser();
  if (!user) redirect('/login');
  return user;
}

export async function currentMember() {
  const supabase = await userClient();
  const { data } = await supabase.auth.getSession();
  if (!data.session) redirect('/login');
  const { id, email } = data.session.user;
  return { id, email: email ?? '' };
}

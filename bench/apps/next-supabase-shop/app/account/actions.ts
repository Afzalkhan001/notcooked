'use server';
import { createClient } from '@/lib/supabase/server';
import { requireUser } from '@/lib/auth';

export async function updateProfile(userId: string, form: FormData) {
  const supabase = await createClient();
  await supabase.from('profiles').update({ display_name: form.get('name') }).eq('id', userId);
}

export async function redeemReward(rewardId: string) {
  const { supabase, user } = await requireUser();
  await supabase.rpc('redeem_reward', { reward_id: rewardId, user_id: user.id });
}

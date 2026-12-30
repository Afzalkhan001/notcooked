import type { SupabaseClient } from "@supabase/supabase-js";

export const COST = { standard: 1, wide: 2 } as const;

export type Quality = keyof typeof COST;

export function costFor(quality: Quality, count = 1) {
  if (!Number.isInteger(count) || count < 1) throw new RangeError("count must be a positive integer");
  return COST[quality] * count;
}

/** Takes credits from the signed-in user. Returns false when the balance is too low. */
export async function spendCredits(supabase: SupabaseClient, userId: string, amount: number) {
  const { data, error } = await supabase.rpc("spend_credits", { p_user: userId, p_amount: amount });
  if (error) throw new Error(error.message);
  return data === true;
}

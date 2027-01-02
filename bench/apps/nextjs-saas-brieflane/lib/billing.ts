import 'server-only';
import Stripe from 'stripe';
import { env } from './env';
import { serviceClient } from './supabase';

export const stripe = new Stripe(env.STRIPE_SECRET_KEY);

export const plans = {
  studio: { label: 'Studio plan', cents: 2900, monthlyCredits: 100 },
  agency: { label: 'Agency plan', cents: 9900, monthlyCredits: 500 },
} as const;

export const packs = {
  small: { label: '50 credits', cents: 1500, credits: 50 },
  large: { label: '250 credits', cents: 6000, credits: 250 },
} as const;

export const SEAT_CENTS = 800;
export const RUSH_CENTS = 1200;

export type PlanName = keyof typeof plans;
export type PackName = keyof typeof packs;

export const isPlan = (value: unknown): value is PlanName => typeof value === 'string' && Object.hasOwn(plans, value);
export const isPack = (value: unknown): value is PackName => typeof value === 'string' && Object.hasOwn(packs, value);

export async function addCredits(userId: string, amount: number) {
  const { error } = await serviceClient().rpc('add_credits', { p_user: userId, p_amount: amount });
  if (error) throw error;
}

export async function addCreditsFor(ref: string, userId: string, amount: number) {
  const { error } = await serviceClient().rpc('add_credits_for', { p_ref: ref, p_user: userId, p_amount: amount });
  if (error) throw error;
}

export async function setPlan(userId: string, plan: PlanName | 'free', subscriptionId: string | null) {
  const { error } = await serviceClient()
    .from('profiles')
    .update({ plan, subscription_id: subscriptionId })
    .eq('id', userId);
  if (error) throw error;
}

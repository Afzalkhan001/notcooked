import Stripe from "stripe";

export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

export const CREDIT_PACKS = {
  starter: { credits: 50, label: "Starter pack" },
  creator: { credits: 200, label: "Creator pack" },
  studio: { credits: 1000, label: "Studio pack" },
} as const;

export type PackId = keyof typeof CREDIT_PACKS;

export const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

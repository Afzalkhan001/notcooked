import type { NextApiRequest, NextApiResponse } from "next";
import type Stripe from "stripe";
import { db } from "~/db";
import { enrollments } from "~/db/schema";
import { stripe } from "~/lib/stripe";

export const config = { api: { bodyParser: false } };

async function readBody(req: NextApiRequest) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).end();

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(
      await readBody(req),
      req.headers["stripe-signature"] as string,
      process.env.STRIPE_WEBHOOK_SECRET!,
    );
  } catch {
    return res.status(400).json({ error: "Invalid signature" });
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    await db
      .insert(enrollments)
      .values({
        userId: Number(session.metadata?.userId),
        courseId: Number(session.metadata?.courseId),
        stripeSessionId: session.id,
      })
      .onConflictDoNothing();
  }

  return res.status(200).json({ received: true });
}

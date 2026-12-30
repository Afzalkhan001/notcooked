import { stripe } from "@/lib/stripe";
import { createAdminClient } from "@/lib/supabase/admin";

export async function POST(request: Request) {
  const signature = request.headers.get("stripe-signature");
  if (!signature) return new Response("Missing signature", { status: 400 });

  let event;
  try {
    event = stripe.webhooks.constructEvent(await request.text(), signature, process.env.STRIPE_WEBHOOK_SECRET!);
  } catch {
    return new Response("Bad signature", { status: 400 });
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    const userId = session.client_reference_id;

    if (userId && session.metadata?.kind === "credits") {
      const admin = createAdminClient();
      const { error } = await admin.from("purchases").insert({
        user_id: userId,
        stripe_session_id: session.id,
        amount_cents: session.amount_total,
      });
      if (error?.code === "23505") return Response.json({ received: true });
      if (error) return new Response("Could not record purchase", { status: 500 });

      const grant = await admin.rpc("grant_credits", {
        p_user: userId,
        p_amount: Number(session.metadata.credits),
      });
      if (grant.error) {
        // Drop the record so Stripe's retry can grant the credits.
        await admin.from("purchases").delete().eq("stripe_session_id", session.id);
        return new Response("Could not add credits", { status: 500 });
      }
    }
  }

  return Response.json({ received: true });
}

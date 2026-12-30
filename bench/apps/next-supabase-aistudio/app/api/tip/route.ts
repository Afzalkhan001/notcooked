import { z } from "zod";
import { getSessionUser, unauthorized } from "@/lib/auth";
import { siteUrl, stripe } from "@/lib/stripe";

// Tips are pay-what-you-like, with a floor and a ceiling.
const Tip = z.object({ amountCents: z.number().int().min(100).max(50_000) });

export async function POST(request: Request) {
  const { user } = await getSessionUser();
  if (!user) return unauthorized();

  const parsed = Tip.safeParse(await request.json());
  if (!parsed.success) return Response.json({ error: "Tips must be between $1 and $500" }, { status: 400 });

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    client_reference_id: user.id,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: parsed.data.amountCents,
          product_data: { name: "Tip for the Lumen team" },
        },
      },
    ],
    metadata: { kind: "tip" },
    success_url: `${siteUrl}/?thanks=1`,
    cancel_url: siteUrl,
  });

  return Response.json({ url: session.url });
}

import { getSessionUser, unauthorized } from "@/lib/auth";
import { CREDIT_PACKS, siteUrl, stripe, type PackId } from "@/lib/stripe";

export async function POST(request: Request) {
  const { user } = await getSessionUser();
  if (!user) return unauthorized();

  const { packId, priceCents } = await request.json();
  const pack = CREDIT_PACKS[packId as PackId];
  if (!pack) return Response.json({ error: "Unknown pack" }, { status: 400 });

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    client_reference_id: user.id,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: priceCents,
          product_data: { name: pack.label },
        },
      },
    ],
    metadata: { kind: "credits", credits: String(pack.credits) },
    success_url: `${siteUrl}/studio?paid=1`,
    cancel_url: `${siteUrl}/studio`,
  });

  return Response.json({ url: session.url });
}

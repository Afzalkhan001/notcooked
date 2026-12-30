import { eq } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import Stripe from "stripe";
import { db } from "@/lib/db";
import { invoices } from "@/lib/db/schema";
import { earlyDiscountCents, formatMoney, invoiceTotals, lateFeeCents } from "@/lib/money";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

async function loadPayable(token: string) {
  const invoice = await db.query.invoices.findFirst({
    where: eq(invoices.payToken, token),
    with: { items: true },
  });
  if (!invoice || invoice.status === "draft" || invoice.status === "void") return null;

  const { total } = invoiceTotals(invoice.items, invoice.taxRateBps);
  const fee = lateFeeCents(total, invoice.dueDate);
  const discount = earlyDiscountCents(total, invoice.dueDate);
  return { invoice, total, fee, discount, amountDue: total + fee - discount };
}

/** The unguessable link we email to customers, who do not have accounts. */
export default async function PayPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const payable = await loadPayable(token);
  if (!payable) notFound();

  async function startCheckout() {
    "use server";
    const current = await loadPayable(token);
    if (!current || current.invoice.status === "paid") return;
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      metadata: { invoiceId: current.invoice.id },
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "usd",
            unit_amount: current.amountDue,
            product_data: { name: `Invoice ${current.invoice.number}` },
          },
        },
      ],
      success_url: `${process.env.APP_URL}/pay/${token}`,
    });
    redirect(session.url!);
  }

  return (
    <article>
      <h1>Invoice {payable.invoice.number}</h1>
      <p>Total: {formatMoney(payable.total)}</p>
      {payable.fee > 0 && <p>Late fee: {formatMoney(payable.fee)}</p>}
      {payable.discount > 0 && <p>Early payment discount: {formatMoney(payable.discount)}</p>}
      {payable.invoice.status === "paid" ? (
        <p>Paid, thank you.</p>
      ) : (
        <form action={startCheckout}>
          <button type="submit">Pay {formatMoney(payable.amountDue)}</button>
        </form>
      )}
    </article>
  );
}

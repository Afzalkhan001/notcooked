import { and, eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { invoices } from "@/lib/db/schema";
import { formatMoney, invoiceTotals, lateFeeCents } from "@/lib/money";
import { markInvoicePaid, sendInvoice } from "../actions";

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;

  const invoice = await db.query.invoices.findFirst({
    where: and(eq(invoices.id, id), eq(invoices.ownerId, user.id)),
    with: { customer: true, items: true },
  });
  if (!invoice) notFound();

  const totals = invoiceTotals(invoice.items, invoice.taxRateBps);
  const lateFee = invoice.status === "sent" ? lateFeeCents(totals.total, invoice.dueDate) : 0;

  return (
    <article>
      <h1>{invoice.number}</h1>
      <p>
        {invoice.customer.name} ({invoice.status})
      </p>
      <ul>
        {invoice.items.map((item) => (
          <li key={item.id}>
            {item.quantity} x {item.description} at {formatMoney(item.unitPriceCents)}
          </li>
        ))}
      </ul>
      <p>Tax: {formatMoney(totals.tax)}</p>
      <p>Total: {formatMoney(totals.total)}</p>
      {lateFee > 0 && <p>Late fee accrued: {formatMoney(lateFee)}</p>}

      {invoice.status === "draft" && (
        <form action={sendInvoice.bind(null, invoice.id)}>
          <button type="submit">Send to customer</button>
        </form>
      )}
      {invoice.status === "sent" && (
        <form action={markInvoicePaid.bind(null, invoice.id)}>
          <button type="submit">Mark as paid</button>
        </form>
      )}
    </article>
  );
}

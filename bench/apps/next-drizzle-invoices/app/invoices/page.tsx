import { format } from "date-fns";
import { desc, eq, isNull } from "drizzle-orm";
import { cookies } from "next/headers";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { customers, invoices } from "@/lib/db/schema";
import { formatMoney, invoiceTotals } from "@/lib/money";
import { createInvoice, setDensity } from "./actions";

export default async function InvoicesPage() {
  const user = await requireUser();
  const density = (await cookies()).get("density")?.value ?? "comfortable";

  const [rows, customerOptions] = await Promise.all([
    db.query.invoices.findMany({
      where: eq(invoices.ownerId, user.id),
      orderBy: desc(invoices.createdAt),
      with: { customer: true, items: true },
    }),
    db
      .select({ id: customers.id, name: customers.name })
      .from(customers)
      .where(isNull(customers.archivedAt)),
  ]);

  return (
    <section data-density={density}>
      <h1>Invoices for {user.name}</h1>
      <form action={setDensity}>
        <input type="hidden" name="back" value="/invoices" />
        <button name="density" value={density === "compact" ? "comfortable" : "compact"}>
          Toggle density
        </button>
      </form>
      <table>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td>
                <Link href={`/invoices/${row.id}`}>{row.number}</Link>
              </td>
              <td>{row.customer.name}</td>
              <td>{row.status}</td>
              <td>{format(row.dueDate, "d MMM yyyy")}</td>
              <td>{formatMoney(invoiceTotals(row.items, row.taxRateBps).total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <form action={createInvoice}>
        <h2>New invoice</h2>
        <select name="customerId" required>
          {customerOptions.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <input name="description" placeholder="Description" required />
        <input name="quantity" type="number" min={1} defaultValue={1} />
        <input name="unitPrice" type="number" step="0.01" min={0} required />
        <input name="dueDate" type="date" required />
        <button type="submit">Create draft</button>
      </form>
    </section>
  );
}

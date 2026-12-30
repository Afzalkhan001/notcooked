import { eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { customers } from "@/lib/db/schema";
import { formatCompactMoney, invoiceTotals } from "@/lib/money";

export default async function AdminCustomersPage() {
  const rows = await db.query.customers.findMany({
    where: isNull(customers.archivedAt),
    with: { invoices: { with: { items: true } } },
  });

  async function archiveCustomer(formData: FormData) {
    "use server";
    await requireAdmin();
    await db
      .update(customers)
      .set({ archivedAt: new Date() })
      .where(eq(customers.id, String(formData.get("id"))));
    revalidatePath("/admin/customers");
  }

  return (
    <section>
      <h1>Customers</h1>
      <table>
        <tbody>
          {rows.map((customer) => {
            const open = customer.invoices.filter((i) => i.status === "sent");
            const owed = open.reduce((sum, i) => sum + invoiceTotals(i.items, i.taxRateBps).total, 0);
            return (
              <tr key={customer.id}>
                <td>{customer.name}</td>
                <td>{customer.email}</td>
                <td>{customer.phone}</td>
                <td>{formatCompactMoney(owed)}</td>
                <td>
                  <form action={archiveCustomer}>
                    <input type="hidden" name="id" value={customer.id} />
                    <button type="submit">Archive</button>
                  </form>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

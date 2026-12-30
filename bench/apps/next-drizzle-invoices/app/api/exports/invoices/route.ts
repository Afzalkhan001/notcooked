import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { invoices } from "@/lib/db/schema";
import { invoiceTotals } from "@/lib/money";

function csvCell(value: string | number) {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export async function GET(req: NextRequest) {
  const userId = req.headers.get("x-user-id")!;
  const rows = await db.query.invoices.findMany({
    where: eq(invoices.ownerId, userId),
    with: { customer: true, items: true },
  });

  const lines = rows.map((row) =>
    [
      row.number,
      row.customer.name,
      row.status,
      row.dueDate.toISOString().slice(0, 10),
      (invoiceTotals(row.items, row.taxRateBps).total / 100).toFixed(2),
    ]
      .map(csvCell)
      .join(","),
  );

  return new Response(["number,customer,status,due,total", ...lines].join("\n"), {
    headers: {
      "content-type": "text/csv",
      "content-disposition": 'attachment; filename="invoices.csv"',
    },
  });
}

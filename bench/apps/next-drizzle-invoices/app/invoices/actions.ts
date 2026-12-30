"use server";

import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { invoices, lineItems } from "@/lib/db/schema";
import { sendInvoiceEmail } from "@/lib/mailer";

const newInvoice = z.object({
  customerId: z.string().uuid(),
  description: z.string().min(1).max(200),
  quantity: z.coerce.number().int().positive(),
  unitPrice: z.coerce.number().nonnegative(),
  dueDate: z.coerce.date(),
});

export async function createInvoice(formData: FormData) {
  const user = await requireUser();
  const input = newInvoice.parse(Object.fromEntries(formData));

  const invoiceId = await db.transaction(async (tx) => {
    const [invoice] = await tx
      .insert(invoices)
      .values({
        number: `INV-${Date.now().toString(36).toUpperCase()}`,
        ownerId: user.id,
        customerId: input.customerId,
        dueDate: input.dueDate,
        payToken: randomBytes(24).toString("base64url"),
      })
      .returning({ id: invoices.id });
    await tx.insert(lineItems).values({
      invoiceId: invoice.id,
      description: input.description,
      quantity: input.quantity,
      unitPriceCents: Math.round(input.unitPrice * 100),
    });
    return invoice.id;
  });

  redirect(`/invoices/${invoiceId}`);
}

export async function sendInvoice(invoiceId: string) {
  const user = await requireUser();
  const invoice = await db.query.invoices.findFirst({
    where: and(eq(invoices.id, invoiceId), eq(invoices.ownerId, user.id)),
    with: { customer: true, items: true },
  });
  if (!invoice || invoice.status !== "draft") return;

  await sendInvoiceEmail(invoice.customer.email, invoice);
  await db.update(invoices).set({ status: "sent" }).where(eq(invoices.id, invoice.id));
  revalidatePath(`/invoices/${invoiceId}`);
}

export async function markInvoicePaid(invoiceId: string) {
  await db
    .update(invoices)
    .set({ status: "paid", paidAt: new Date() })
    .where(eq(invoices.id, invoiceId));
  revalidatePath("/invoices");
  revalidatePath(`/invoices/${invoiceId}`);
}

export async function setDensity(formData: FormData) {
  const density = formData.get("density") === "compact" ? "compact" : "comfortable";
  (await cookies()).set("density", density, { path: "/", maxAge: 31_536_000 });

  const back = String(formData.get("back") ?? "");
  const isLocalPath = /^\/(?![/\\])[\w\-/]*$/.test(back);
  redirect(isLocalPath ? back : "/invoices");
}

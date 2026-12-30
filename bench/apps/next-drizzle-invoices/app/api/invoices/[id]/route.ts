import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { invoices } from "@/lib/db/schema";

type Ctx = { params: Promise<{ id: string }> };

const patchSchema = z.object({
  dueDate: z.coerce.date(),
  taxRateBps: z.number().int().min(0).max(5000).optional(),
});

export const PATCH = withUser<Ctx>(async (req, user, { params }) => {
  const { id } = await params;
  const parsed = patchSchema.safeParse(await req.json());
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const [updated] = await db
    .update(invoices)
    .set(parsed.data)
    .where(and(eq(invoices.id, id), eq(invoices.ownerId, user.id)))
    .returning();
  return updated
    ? NextResponse.json(updated)
    : NextResponse.json({ error: "Not found" }, { status: 404 });
});

export const DELETE = withUser<Ctx>(async (_req, user, { params }) => {
  const { id } = await params;
  const [invoice] = await db.select().from(invoices).where(eq(invoices.id, id)).limit(1);
  if (!invoice) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (invoice.ownerId && invoice.ownerId !== user.id) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  await db.delete(invoices).where(eq(invoices.id, id));
  return new NextResponse(null, { status: 204 });
});

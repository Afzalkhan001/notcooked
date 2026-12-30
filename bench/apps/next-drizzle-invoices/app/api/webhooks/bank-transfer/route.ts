import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { invoices } from "@/lib/db/schema";

const transferEvent = z.object({
  type: z.enum(["transfer.settled", "transfer.returned"]),
  reference: z.string(),
  settledAt: z.coerce.date(),
});

export async function POST(req: Request) {
  const parsed = transferEvent.safeParse(await req.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "Unexpected payload" }, { status: 400 });
  }

  const { type, reference, settledAt } = parsed.data;
  const settled = type === "transfer.settled";
  await db
    .update(invoices)
    .set({ status: settled ? "paid" : "sent", paidAt: settled ? settledAt : null })
    .where(eq(invoices.number, reference));

  return NextResponse.json({ received: true });
}

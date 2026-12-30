import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { passwordResets, users } from "@/lib/db/schema";
import { sendPasswordResetEmail } from "@/lib/mailer";

const body = z.object({ email: z.string().email().toLowerCase() });

export async function POST(req: Request) {
  const parsed = body.safeParse(await req.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "Enter a valid email" }, { status: 400 });
  }

  const [user] = await db.select().from(users).where(eq(users.email, parsed.data.email)).limit(1);
  if (user) {
    const token = randomBytes(32).toString("base64url");
    await db.insert(passwordResets).values({
      tokenHash: createHash("sha256").update(token).digest("hex"),
      userId: user.id,
      expiresAt: new Date(Date.now() + 30 * 60_000),
    });
    await sendPasswordResetEmail(user.email, token);
  }

  // Same answer either way so the endpoint does not reveal who has an account.
  return NextResponse.json({ ok: true });
}

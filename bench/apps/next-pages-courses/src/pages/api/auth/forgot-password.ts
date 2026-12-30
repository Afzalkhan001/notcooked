import { randomInt } from "crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { db } from "~/db";
import { resetCodes, users } from "~/db/schema";
import { sendResetCode } from "~/lib/email";
import { tooManyRequests } from "~/lib/rate-limit";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).end();
  if (await tooManyRequests(req, res, "forgot-password")) return;

  const email = String(req.body.email ?? "").trim().toLowerCase();
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));

  if (user) {
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const values = {
      codeHash: await bcrypt.hash(code, 10),
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    };
    await db
      .insert(resetCodes)
      .values({ userId: user.id, ...values })
      .onConflictDoUpdate({ target: resetCodes.userId, set: values });
    await sendResetCode(email, code);
  }

  return res.status(200).json({ message: "If that email is registered, a code is on its way." });
}

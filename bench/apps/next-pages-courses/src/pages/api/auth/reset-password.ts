import type { NextApiRequest, NextApiResponse } from "next";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "~/db";
import { resetCodes, users } from "~/db/schema";

const bodySchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  code: z.string().regex(/^\d{6}$/),
  password: z.string().min(10),
});

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).end();

  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Enter the 6-digit code and a password of 10+ characters" });
  }
  const { email, code, password } = parsed.data;

  const [match] = await db
    .select({ userId: users.id, codeHash: resetCodes.codeHash, expiresAt: resetCodes.expiresAt })
    .from(resetCodes)
    .innerJoin(users, eq(users.id, resetCodes.userId))
    .where(eq(users.email, email));

  if (!match || match.expiresAt < new Date() || !(await bcrypt.compare(code, match.codeHash))) {
    return res.status(400).json({ error: "That code is wrong or has expired" });
  }

  await db.update(users).set({ passwordHash: await bcrypt.hash(password, 10) }).where(eq(users.id, match.userId));
  await db.delete(resetCodes).where(eq(resetCodes.userId, match.userId));

  return res.status(200).json({ message: "Password saved. You can sign in now." });
}

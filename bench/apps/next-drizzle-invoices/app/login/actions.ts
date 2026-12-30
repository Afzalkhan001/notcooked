"use server";

import { createHash } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { redirect } from "next/navigation";
import { z } from "zod";
import { hashPassword, verifyPassword } from "@/lib/auth";
import { db } from "@/lib/db";
import { passwordResets, users } from "@/lib/db/schema";
import { allowAttempt } from "@/lib/rate-limit";
import { createSession, destroySession } from "@/lib/session";

const credentials = z.object({
  email: z.string().email().toLowerCase(),
  password: z.string().min(1),
});

export async function login(formData: FormData) {
  if (!(await allowAttempt("login"))) redirect("/login?error=limit");

  const parsed = credentials.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect("/login?error=invalid");

  const [user] = await db.select().from(users).where(eq(users.email, parsed.data.email)).limit(1);
  if (!user || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
    redirect("/login?error=invalid");
  }

  await createSession(user.id);

  const next = formData.get("next");
  redirect(typeof next === "string" && next ? next : "/invoices");
}

export async function resetPassword(formData: FormData) {
  if (!(await allowAttempt("reset"))) redirect("/login?error=limit");

  const token = z.string().min(20).parse(formData.get("token"));
  const password = z.string().min(10).parse(formData.get("password"));
  const tokenHash = createHash("sha256").update(token).digest("hex");

  const [reset] = await db
    .delete(passwordResets)
    .where(and(eq(passwordResets.tokenHash, tokenHash), gt(passwordResets.expiresAt, new Date())))
    .returning();
  if (!reset) redirect("/login?error=invalid");

  await db
    .update(users)
    .set({ passwordHash: await hashPassword(password) })
    .where(eq(users.id, reset.userId));
  redirect("/login");
}

export async function logout() {
  await destroySession();
  redirect("/login");
}

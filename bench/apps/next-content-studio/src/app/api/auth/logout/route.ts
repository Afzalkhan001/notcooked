import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, revokeSession } from "@/lib/session";

export async function POST() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  if (token) {
    try {
      await revokeSession(token);
    } catch (err) {
      console.warn("Session could not be revoked", err);
    }
    cookieStore.delete(SESSION_COOKIE);
  }
  return NextResponse.json({ ok: true });
}

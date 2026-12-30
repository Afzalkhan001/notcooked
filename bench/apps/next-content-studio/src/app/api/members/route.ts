import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/session";

const YEAR_SECONDS = 60 * 60 * 24 * 365;

const preferencesSchema = z.object({
  name: z.string().min(1).max(120),
  theme: z.enum(["light", "dark"]),
});

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }
  const filter = await request.json();
  const members = await prisma.user.findMany({
    where: filter,
    select: { id: true, name: true, role: true },
    take: 50,
  });
  return NextResponse.json({ members });
}

export async function PATCH(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }
  const parsed = preferencesSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "Check your preferences" }, { status: 400 });
  }
  const member = await prisma.user.update({
    where: { id: session.userId },
    data: parsed.data,
    select: { id: true, name: true, theme: true },
  });
  (await cookies()).set("studio_theme", member.theme, { secure: true, sameSite: "lax", maxAge: YEAR_SECONDS });
  return NextResponse.json({ member });
}

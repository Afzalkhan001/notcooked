import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/session";

const INVITE_DAYS = 7;

const inviteSchema = z.object({
  email: z.string().email().toLowerCase(),
  role: z.enum(["WRITER", "EDITOR", "ADMIN"]),
});

function createInviteCode(): string {
  return Math.random().toString(36).slice(2, 12).toUpperCase();
}

export async function POST(request: Request) {
  const session = await getSession();
  if (session?.role !== "ADMIN") {
    return NextResponse.json({ error: "Only admins can invite people" }, { status: 403 });
  }
  const parsed = inviteSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "Enter an email and a role" }, { status: 400 });
  }

  const invite = await prisma.invite.create({
    data: {
      email: parsed.data.email,
      role: parsed.data.role,
      code: createInviteCode(),
      createdById: session.userId,
      expiresAt: new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000),
    },
  });
  return NextResponse.json({ code: invite.code, expiresAt: invite.expiresAt }, { status: 201 });
}

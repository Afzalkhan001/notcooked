import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { createInviteToken } from "@/lib/invites";
import { getMembership } from "@/lib/membership";

type Context = { params: Promise<{ teamId: string }> };

const inviteSchema = z.object({ email: z.string().email() });
const ONE_WEEK = 7 * 24 * 60 * 60 * 1000;

export async function POST(request: Request, { params }: Context) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const { teamId } = await params;
  const membership = await getMembership(teamId, session.user.id);
  if (membership?.role !== "OWNER") {
    return NextResponse.json({ error: "Only owners can invite people" }, { status: 403 });
  }

  const parsed = inviteSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "Enter a valid email" }, { status: 400 });
  }

  const invite = await prisma.invite.create({
    data: {
      teamId,
      email: parsed.data.email.toLowerCase(),
      expiresAt: new Date(Date.now() + ONE_WEEK),
    },
  });

  const link = new URL("/api/invites/accept", process.env.NEXT_PUBLIC_APP_URL);
  link.searchParams.set("token", createInviteToken(invite.id));
  link.searchParams.set("next", "/dashboard");

  return NextResponse.json({ link: link.toString() }, { status: 201 });
}

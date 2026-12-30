import { NextResponse, type NextRequest } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { readInviteToken } from "@/lib/invites";

export async function GET(request: NextRequest) {
  const { searchParams, pathname, search, origin } = request.nextUrl;

  const session = await auth();
  if (!session?.user?.id) {
    const signInUrl = new URL("/signin", origin);
    signInUrl.searchParams.set("callbackUrl", `${pathname}${search}`);
    return NextResponse.redirect(signInUrl);
  }

  const inviteId = readInviteToken(searchParams.get("token") ?? "");
  const invite = inviteId ? await prisma.invite.findUnique({ where: { id: inviteId } }) : null;

  if (!invite || invite.acceptedAt || invite.expiresAt < new Date()) {
    return NextResponse.json({ error: "This invite is no longer valid" }, { status: 410 });
  }
  if (invite.email !== session.user.email?.toLowerCase()) {
    return NextResponse.json({ error: "This invite was sent to another address" }, { status: 403 });
  }

  await prisma.$transaction([
    prisma.membership.upsert({
      where: { userId_teamId: { userId: session.user.id, teamId: invite.teamId } },
      create: { userId: session.user.id, teamId: invite.teamId },
      update: {},
    }),
    prisma.invite.update({ where: { id: invite.id }, data: { acceptedAt: new Date() } }),
  ]);

  const next = searchParams.get("next") ?? "/dashboard";
  return NextResponse.redirect(new URL(next, request.url));
}

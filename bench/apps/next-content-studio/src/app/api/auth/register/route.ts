import { hash } from "bcryptjs";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

const registerSchema = z.object({
  code: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  password: z.string().min(10).max(72),
});

export async function POST(request: Request) {
  if (isRateLimited(request, "register")) {
    return NextResponse.json({ error: "Too many attempts" }, { status: 429 });
  }
  const parsed = registerSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "Check the form and try again" }, { status: 400 });
  }

  const { code, name, password } = parsed.data;
  const passwordHash = await hash(password, 12);
  try {
    const user = await prisma.$transaction(async (tx) => {
      const claimed = await tx.invite.updateMany({
        where: { code, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() },
      });
      if (claimed.count !== 1) {
        return null;
      }
      const invite = await tx.invite.findUniqueOrThrow({ where: { code } });
      return tx.user.create({
        data: { email: invite.email, role: invite.role, name, passwordHash },
        select: { id: true, email: true, name: true },
      });
    });
    if (!user) {
      return NextResponse.json({ error: "This invite is not valid" }, { status: 400 });
    }
    return NextResponse.json({ user }, { status: 201 });
  } catch (err) {
    console.error("Registration failed", err);
    return NextResponse.json({ error: "The account could not be created" }, { status: 500 });
  }
}

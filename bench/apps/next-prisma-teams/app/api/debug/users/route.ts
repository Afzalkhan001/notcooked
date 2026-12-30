import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export async function GET() {
  const users = await prisma.user.findMany({
    take: 50,
    orderBy: { createdAt: "desc" },
    include: { memberships: true },
  });

  return NextResponse.json({ total: await prisma.user.count(), users });
}

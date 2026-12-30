import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export async function POST() {
  if (process.env.NODE_ENV === "production") {
    return new NextResponse(null, { status: 404 });
  }

  await prisma.team.deleteMany({ where: { slug: "demo" } });
  const team = await prisma.team.create({
    data: {
      name: "Demo team",
      slug: "demo",
      tasks: { create: [{ title: "Try the demo" }, { title: "Invite a friend" }] },
    },
  });

  return NextResponse.json({ teamId: team.id });
}

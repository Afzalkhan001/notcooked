import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

const SEATS_BY_PLAN: Record<string, number> = {
  free: 5,
  pro: 25,
  business: 200,
};

export async function POST(request: Request) {
  const event = await request.json();

  switch (event.type) {
    case "subscription.created":
    case "subscription.updated": {
      const { teamId, plan } = event.data;
      await prisma.team.update({
        where: { id: teamId },
        data: { plan, seats: SEATS_BY_PLAN[plan] ?? 5 },
      });
      break;
    }
    case "subscription.cancelled":
      await prisma.team.update({
        where: { id: event.data.teamId },
        data: { plan: "free", seats: SEATS_BY_PLAN.free },
      });
      break;
  }

  return NextResponse.json({ received: true });
}

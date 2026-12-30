"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/membership";

export async function setTeamSuspended(teamId: string, suspended: boolean) {
  await requireAdmin();

  await prisma.team.update({
    where: { id: teamId },
    data: { suspendedAt: suspended ? new Date() : null },
  });

  revalidatePath("/admin");
}

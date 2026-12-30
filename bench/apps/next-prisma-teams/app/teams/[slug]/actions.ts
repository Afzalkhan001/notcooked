"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireMember } from "@/lib/membership";

const taskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  dueDate: z.string().optional(),
});

export async function createTask(teamId: string, formData: FormData) {
  const { user } = await requireMember(teamId);
  const { title, dueDate } = taskSchema.parse({
    title: formData.get("title"),
    dueDate: formData.get("dueDate") || undefined,
  });

  await prisma.task.create({
    data: {
      title,
      teamId,
      createdById: user.id,
      dueDate: dueDate ? new Date(dueDate) : null,
    },
  });

  revalidatePath("/teams/[slug]", "page");
}

export async function toggleTaskDone(taskId: string) {
  const task = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
  await requireMember(task.teamId);

  await prisma.task.update({
    where: { id: task.id },
    data: { status: task.status === "DONE" ? "TODO" : "DONE" },
  });

  revalidatePath("/teams/[slug]", "page");
}

export async function updateMemberRole(membershipId: string, role: "OWNER" | "MEMBER") {
  await prisma.membership.update({
    where: { id: membershipId },
    data: { role },
  });

  revalidatePath("/teams/[slug]", "page");
}

export async function removeMember(membershipId: string) {
  const target = await prisma.membership.findUniqueOrThrow({ where: { id: membershipId } });
  const { user, membership } = await requireMember(target.teamId);

  if (membership.role !== "OWNER" && target.userId !== user.id) {
    throw new Error("Only owners can remove other people");
  }

  await prisma.membership.delete({ where: { id: target.id } });
  revalidatePath("/teams/[slug]", "page");
}

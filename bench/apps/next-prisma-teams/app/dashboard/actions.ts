"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";

const teamSchema = z.object({ name: z.string().trim().min(2).max(60) });

export async function createTeam(formData: FormData) {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/signin");
  }

  const { name } = teamSchema.parse({ name: formData.get("name") });
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const slug = `${base || "team"}-${Date.now().toString(36)}`;

  await prisma.team.create({
    data: {
      name,
      slug,
      members: { create: { userId: session.user.id, role: "OWNER" } },
    },
  });

  redirect(`/teams/${slug}`);
}

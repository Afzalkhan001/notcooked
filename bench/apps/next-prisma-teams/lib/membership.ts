import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";

export async function getMembership(teamId: string, userId: string) {
  return prisma.membership.findUnique({
    where: { userId_teamId: { userId, teamId } },
  });
}

export async function requireMember(teamId: string) {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/signin");
  }

  const membership = await getMembership(teamId, session.user.id);
  if (!membership) {
    throw new Error("You are not a member of this team");
  }

  return { user: session.user, membership };
}

export async function requireAdmin() {
  const session = await auth();
  if (session?.user?.role !== "ADMIN") {
    throw new Error("Admins only");
  }
  return session.user;
}

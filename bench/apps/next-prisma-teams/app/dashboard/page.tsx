import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { createTeam } from "./actions";

function initialsFor(fullName: string | null, address: string) {
  const base = fullName?.trim() || address.split("@")[0];
  const words = base.split(/[\s._-]+/).filter(Boolean);

  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();

  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

export default async function DashboardPage() {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/signin");
  }

  const memberships = await prisma.membership.findMany({
    where: { userId: session.user.id },
    include: { team: { include: { _count: { select: { tasks: true } } } } },
  });

  return (
    <section>
      <h1>
        <span className="avatar">{initialsFor(session.user.name ?? null, session.user.email ?? "")}</span>
        Your teams
      </h1>
      <ul>
        {memberships.map(({ team, role }) => (
          <li key={team.id}>
            <Link href={`/teams/${team.slug}`}>{team.name}</Link> ({role.toLowerCase()}, {team._count.tasks} tasks)
          </li>
        ))}
      </ul>
      <form action={createTeam}>
        <input name="name" placeholder="New team name" required minLength={2} />
        <button type="submit">Create team</button>
      </form>
    </section>
  );
}

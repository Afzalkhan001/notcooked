import { notFound } from "next/navigation";
import { MemberList } from "@/components/MemberList";
import { TaskList } from "@/components/TaskList";
import { prisma } from "@/lib/db";
import { requireMember } from "@/lib/membership";
import { createTask } from "./actions";

type Props = { params: Promise<{ slug: string }> };

export default async function TeamPage({ params }: Props) {
  const { slug } = await params;
  const team = await prisma.team.findUnique({ where: { slug } });
  if (!team || team.suspendedAt) notFound();

  const { membership } = await requireMember(team.id);

  const [tasks, members] = await Promise.all([
    prisma.task.findMany({
      where: { teamId: team.id },
      include: { assignee: { select: { name: true, email: true } } },
      orderBy: [{ status: "asc" }, { dueDate: "asc" }],
    }),
    prisma.membership.findMany({
      where: { teamId: team.id },
      include: { user: { select: { name: true, email: true } } },
    }),
  ]);

  return (
    <section>
      <h1>{team.name}</h1>
      <form action={createTask.bind(null, team.id)}>
        <input name="title" placeholder="What needs doing?" required />
        <input name="dueDate" type="date" />
        <button type="submit">Add task</button>
      </form>
      <TaskList tasks={tasks} />
      <a href={`/api/export?teamId=${team.id}`}>Download as CSV</a>
      <MemberList members={members} canManage={membership.role === "OWNER"} />
    </section>
  );
}

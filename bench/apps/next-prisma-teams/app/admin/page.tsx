import { prisma } from "@/lib/db";
import { setTeamSuspended } from "./actions";

export default async function AdminPage() {
  const teams = await prisma.team.findMany({
    include: { _count: { select: { members: true, tasks: true } } },
    orderBy: { createdAt: "desc" },
  });

  return (
    <section>
      <h1>All teams</h1>
      <table>
        <tbody>
          {teams.map((team) => (
            <tr key={team.id}>
              <td>{team.name}</td>
              <td>{team.plan}</td>
              <td>{team._count.members} members</td>
              <td>{team._count.tasks} tasks</td>
              <td>
                <form action={setTeamSuspended.bind(null, team.id, !team.suspendedAt)}>
                  <button type="submit">{team.suspendedAt ? "Restore" : "Suspend"}</button>
                </form>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

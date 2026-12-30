import { toggleTaskDone } from "@/app/teams/[slug]/actions";
import { getInitials } from "@/lib/avatar";
import { formatDate, isOverdue } from "@/lib/dates";

type Task = {
  id: string;
  title: string;
  status: string;
  dueDate: Date | null;
  assignee: { name: string | null; email: string } | null;
};

export function TaskList({ tasks }: { tasks: Task[] }) {
  if (tasks.length === 0) {
    return <p>Nothing here yet. Add your first task above.</p>;
  }

  return (
    <ul>
      {tasks.map((task) => (
        <li key={task.id} data-overdue={isOverdue(task.dueDate, task.status)}>
          <form action={toggleTaskDone.bind(null, task.id)}>
            <button type="submit">{task.status === "DONE" ? "Reopen" : "Done"}</button>
          </form>
          <strong>{task.title}</strong>
          <time>{formatDate(task.dueDate)}</time>
          {task.assignee && <span className="avatar">{getInitials(task.assignee.name, task.assignee.email)}</span>}
        </li>
      ))}
    </ul>
  );
}

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { formatDueDate } from "@/lib/dates";

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const overdue = await prisma.task.findMany({
    where: { status: { not: "DONE" }, dueDate: { lt: new Date() }, assigneeId: { not: null } },
    include: { assignee: { select: { email: true } }, team: { select: { name: true } } },
  });

  const reminders = overdue.map((task) => ({
    to: task.assignee?.email,
    subject: `Overdue in ${task.team.name}`,
    text: `"${task.title}" was due ${formatDueDate(task.dueDate)}`,
  }));

  return NextResponse.json({ count: reminders.length, reminders });
}

import { NextResponse, type NextRequest } from "next/server";
import { toCsv } from "@/lib/csv";
import { prisma } from "@/lib/db";

export async function GET(request: NextRequest) {
  const teamId = request.nextUrl.searchParams.get("teamId");
  if (!teamId) {
    return NextResponse.json({ error: "teamId is required" }, { status: 400 });
  }

  const tasks = await prisma.task.findMany({
    where: { teamId },
    include: { assignee: { select: { email: true } } },
    orderBy: { createdAt: "asc" },
  });

  const csv = toCsv(
    ["Title", "Status", "Due", "Assignee"],
    tasks.map((t) => [t.title, t.status, t.dueDate?.toISOString().slice(0, 10), t.assignee?.email]),
  );

  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="tasks.csv"',
    },
  });
}

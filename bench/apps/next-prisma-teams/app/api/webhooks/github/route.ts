import { createHmac, timingSafeEqual } from "crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

function isFromGitHub(body: string, header: string | null) {
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  if (!secret || !header) return false;

  const digest = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  const a = Buffer.from(digest);
  const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: Request) {
  const body = await request.text();
  if (!isFromGitHub(body, request.headers.get("x-hub-signature-256"))) {
    return NextResponse.json({ error: "Bad signature" }, { status: 401 });
  }

  const event = JSON.parse(body);
  if (request.headers.get("x-github-event") !== "issues") {
    return NextResponse.json({ ignored: true });
  }

  const team = await prisma.team.findUnique({ where: { githubRepo: event.repository.full_name } });
  if (!team) {
    return NextResponse.json({ ignored: true });
  }

  if (event.action === "opened") {
    await prisma.task.create({
      data: { title: event.issue.title, issueNumber: event.issue.number, teamId: team.id },
    });
  } else if (event.action === "closed") {
    await prisma.task.updateMany({
      where: { teamId: team.id, issueNumber: event.issue.number },
      data: { status: "DONE" },
    });
  }

  return NextResponse.json({ ok: true });
}

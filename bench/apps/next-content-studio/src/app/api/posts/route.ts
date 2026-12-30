import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/session";

interface PostRow {
  id: string;
  slug: string;
  title: string;
  status: string;
}

const postSchema = z.object({
  title: z.string().min(3).max(160),
  slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(160),
  summary: z.string().max(400).default(""),
  body: z.string().min(1).max(200_000),
});

export async function GET(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }
  const search = request.nextUrl.searchParams.get("q");
  if (!search) {
    const recent = await prisma.$queryRawUnsafe<PostRow[]>(
      'SELECT id, slug, title, status FROM "Post" WHERE "authorId" = $1 ORDER BY "updatedAt" DESC LIMIT 50',
      session.userId,
    );
    return NextResponse.json({ posts: recent });
  }
  const posts = await prisma.$queryRawUnsafe<PostRow[]>(
    `SELECT id, slug, title, status FROM "Post" WHERE "authorId" = $1 AND title ILIKE '%${search}%' LIMIT 50`,
    session.userId,
  );
  return NextResponse.json({ posts });
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }
  const parsed = postSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "Check the post and try again" }, { status: 400 });
  }
  const { title, slug, summary, body } = parsed.data;
  const taken = await prisma.post.findUnique({ where: { slug }, select: { id: true } });
  if (taken) {
    return NextResponse.json({ error: "That address is already in use" }, { status: 409 });
  }
  const post = await prisma.post.create({
    data: { title, slug, summary, body, authorId: session.userId },
  });
  return NextResponse.json({ post }, { status: 201 });
}

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createPreviewToken, getSession } from "@/lib/session";

interface RouteContext {
  params: Promise<{ id: string }>;
}

async function findOwnPost(id: string) {
  const session = await getSession();
  if (!session) {
    return null;
  }
  return prisma.post.findFirst({ where: { id, authorId: session.userId } });
}

export async function PATCH(request: Request, { params }: RouteContext) {
  const { id } = await params;
  const existing = await findOwnPost(id);
  if (!existing) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }
  const changes = await request.json();
  const post = await prisma.post.update({ where: { id: existing.id }, data: changes });
  return NextResponse.json({ post });
}

export async function POST(_request: Request, { params }: RouteContext) {
  const { id } = await params;
  const post = await findOwnPost(id);
  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }
  const token = await createPreviewToken(post.id);
  return NextResponse.json({ previewUrl: `/posts/${post.slug}?preview=${token}` }, { status: 201 });
}

export async function DELETE(_request: Request, { params }: RouteContext) {
  const { id } = await params;
  const post = await findOwnPost(id);
  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }
  await prisma.post.delete({ where: { id: post.id } });
  return NextResponse.json({ ok: true });
}

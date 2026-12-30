import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { MEDIA_ROOT, removeOriginal } from "@/lib/media";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/session";

export async function GET(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }
  const file = request.nextUrl.searchParams.get("file");
  if (!file) {
    return NextResponse.json({ error: "A file name is required" }, { status: 400 });
  }
  try {
    const contents = await readFile(path.join(MEDIA_ROOT, file));
    return new NextResponse(new Uint8Array(contents), {
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": "attachment",
        etag: `"${createHash("md5").update(contents).digest("hex")}"`,
      },
    });
  } catch (err) {
    console.error("Original could not be read", err);
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }
}

export async function DELETE(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }
  const id = request.nextUrl.searchParams.get("id") ?? "";
  const media = await prisma.media.findFirst({ where: { id, ownerId: session.userId } });
  if (!media) {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }
  await prisma.media.delete({ where: { id: media.id } });
  await removeOriginal(media.fileName);
  return NextResponse.json({ ok: true });
}

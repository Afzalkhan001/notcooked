import { NextResponse } from "next/server";
import { importFromStock, importFromUrl, publishWebVersion } from "@/lib/media";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/session";

interface ImportRequest {
  url?: string;
  source?: "stock" | "web";
  width?: string;
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }
  const { url, source = "web", width = "1200" }: ImportRequest = await request.json();
  if (!url) {
    return NextResponse.json({ error: "An image address is required" }, { status: 400 });
  }
  try {
    const fileName = source === "stock" ? await importFromStock(url) : await importFromUrl(url);
    const publicUrl = await publishWebVersion(fileName, width);
    const media = await prisma.media.create({ data: { fileName, ownerId: session.userId } });
    return NextResponse.json({ id: media.id, url: publicUrl }, { status: 201 });
  } catch (err) {
    const error = err as Error;
    return NextResponse.json({ error: error.message, stack: error.stack }, { status: 500 });
  }
}

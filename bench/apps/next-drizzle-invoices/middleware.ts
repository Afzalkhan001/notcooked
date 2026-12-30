import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, readSessionToken } from "@/lib/session";

export async function middleware(req: NextRequest) {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const session = token ? await readSessionToken(token) : null;

  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Always overwritten here, so a client cannot supply its own value.
  const headers = new Headers(req.headers);
  headers.set("x-user-id", session.userId);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/api/exports/:path*"],
};

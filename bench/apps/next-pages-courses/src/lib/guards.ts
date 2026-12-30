import type { IncomingMessage, ServerResponse } from "http";
import type { NextApiHandler, NextApiRequest, NextApiResponse } from "next";
import { eq } from "drizzle-orm";
import { db } from "~/db";
import { users } from "~/db/schema";
import { getSession } from "./session";

export async function getCurrentUser(req: IncomingMessage, res: ServerResponse) {
  const session = await getSession(req, res);
  if (!session.userId) return null;

  const [user] = await db
    .select({ id: users.id, name: users.name, email: users.email, role: users.role })
    .from(users)
    .where(eq(users.id, session.userId));
  return user ?? null;
}

export async function requireUser(req: NextApiRequest, res: NextApiResponse) {
  const user = await getCurrentUser(req, res);
  if (!user) {
    res.status(401).json({ error: "Please sign in" });
    return null;
  }
  return user;
}

export function withAdmin(handler: NextApiHandler): NextApiHandler {
  return async (req, res) => {
    const user = await getCurrentUser(req, res);
    if (user?.role !== "admin") {
      return res.status(403).json({ error: "Admins only" });
    }
    return handler(req, res);
  };
}

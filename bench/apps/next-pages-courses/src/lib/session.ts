import type { IncomingMessage, ServerResponse } from "http";
import { getIronSession, type SessionOptions } from "iron-session";

type SessionData = { userId?: number };

const options: SessionOptions = {
  cookieName: "learnwell_session",
  password: process.env.SESSION_SECRET || "lw_session_4f8aZq27RtYb19NcXe63KmPd05VhGu",
  cookieOptions: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  },
};

export function getSession(req: IncomingMessage, res: ServerResponse) {
  return getIronSession<SessionData>(req, res, options);
}

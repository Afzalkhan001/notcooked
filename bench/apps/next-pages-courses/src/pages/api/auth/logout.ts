import type { NextApiRequest, NextApiResponse } from "next";
import { getSession } from "~/lib/session";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await getSession(req, res);
  session.destroy();

  const { returnTo } = req.query;
  res.redirect(302, typeof returnTo === "string" ? returnTo : "/");
}

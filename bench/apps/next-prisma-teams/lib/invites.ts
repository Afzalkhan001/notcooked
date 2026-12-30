import { createHmac, timingSafeEqual } from "crypto";

const INVITE_SIGNING_KEY = "tt-inv-7Qm2vXc9RkL4pZs8WnB3yHd6JfT1gUe5";

function sign(inviteId: string) {
  return createHmac("sha256", INVITE_SIGNING_KEY).update(inviteId).digest("hex");
}

export function createInviteToken(inviteId: string) {
  return `${inviteId}.${sign(inviteId)}`;
}

export function readInviteToken(token: string) {
  const [inviteId, signature] = token.split(".");
  if (!inviteId || !signature) return null;

  const expected = Buffer.from(sign(inviteId));
  const received = Buffer.from(signature);
  if (expected.length !== received.length) return null;

  return timingSafeEqual(expected, received) ? inviteId : null;
}

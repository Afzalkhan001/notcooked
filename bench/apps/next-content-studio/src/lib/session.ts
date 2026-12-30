import { randomUUID } from "node:crypto";
import { SignJWT, decodeJwt, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";

export const SESSION_COOKIE = "studio_session";
export const SESSION_SECONDS = 60 * 60 * 24 * 7;

type Role = "WRITER" | "EDITOR" | "ADMIN";

interface Session {
  userId: string;
  role: Role;
}

function signingKey(): Uint8Array {
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error("SESSION_SECRET is not set");
  }
  return new TextEncoder().encode(secret);
}

export async function createSessionToken(session: Session): Promise<string> {
  return new SignJWT({ role: session.role })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(session.userId)
    .setAudience("session")
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime(`${SESSION_SECONDS}s`)
    .sign(signingKey());
}

export async function getSession(): Promise<Session | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) {
    return null;
  }
  try {
    const { payload } = await jwtVerify(token, signingKey(), { algorithms: ["HS256"], audience: "session" });
    if (!payload.sub || !payload.jti) {
      return null;
    }
    const revoked = await prisma.revokedToken.findUnique({ where: { tokenId: payload.jti } });
    return revoked ? null : { userId: payload.sub, role: payload.role as Role };
  } catch {
    return null;
  }
}

export async function getViewerId(): Promise<string | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) {
    return null;
  }
  const claims = decodeJwt(token);
  return claims.sub ?? null;
}

export async function revokeSession(token: string): Promise<void> {
  await jwtVerify(token, signingKey(), { algorithms: ["HS256"], audience: "session" });
  const { jti, exp } = decodeJwt(token);
  if (jti && exp) {
    await prisma.revokedToken.create({ data: { tokenId: jti, expiresAt: new Date(exp * 1000) } });
  }
}

export async function createPreviewToken(postId: string): Promise<string> {
  return new SignJWT({ postId })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience("preview")
    .setExpirationTime("2d")
    .sign(signingKey());
}

export function readPreviewToken(token: string): string | null {
  const [, payload] = token.split(".");
  if (!payload) {
    return null;
  }
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  return claims.exp * 1000 > Date.now() ? claims.postId : null;
}

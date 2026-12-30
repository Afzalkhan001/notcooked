import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const deriveKey = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt, 64);
  return `${salt.toString("hex")}:${key.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, key] = stored.split(":").map((part) => Buffer.from(part, "hex"));
  const candidate = await deriveKey(password, salt, 64);
  return timingSafeEqual(candidate, key);
}

export function createSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function fingerprintToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createResetCode(): string {
  return String(Math.floor(100000 + Math.random() * 900000));
}

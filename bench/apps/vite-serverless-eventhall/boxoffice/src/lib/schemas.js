import { randomUUID } from "node:crypto";
import { z } from "zod";

export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const idSchema = z.coerce.number().int().positive();

export const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const password = z.string().min(10).max(72);

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(72),
});

export const forgotSchema = loginSchema.pick({ email: true });

export const resetSchema = z.object({
  token: z.string().regex(/^[a-f0-9]{64}$/),
  password,
});

export const clerkSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  name: z.string().trim().min(2).max(80),
  role: z.enum(["clerk", "manager"]),
  password,
});

// Tills that were offline send their own receipt number and time.
export const saleSchema = z.object({
  allocationId: z.number().int().positive(),
  seats: z.number().int().min(1).max(20),
  guestName: z.string().trim().min(1).max(80),
  email: z.string().trim().email().optional(),
  payment: z.enum(["card", "cash"]),
  station: z.enum(["foyer", "side-door"]).default("foyer"),
  receiptNo: z.string().max(40).default(`BO-${randomUUID().slice(0, 8).toUpperCase()}`),
  soldAt: z.string().datetime().default(() => new Date().toISOString()),
});

/** Makes a search term from what a clerk typed: one line, single spaces, at most 60 characters. */
export function cleanTerm(text) {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
}

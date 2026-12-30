import { z } from "zod";

export interface User {
  id: number;
  email: string;
  name: string;
  role: "customer" | "agent" | "admin";
  teamId: number | null;
  signature: string;
  timezone: string;
}

export interface TicketSummary {
  id: number;
  subject: string;
  status: string;
  priority: string;
  updatedAt: Date;
}

export interface Ticket extends TicketSummary {
  body: string;
  requesterId: number;
  assigneeId: number | null;
}

export interface Comment {
  id: number;
  body: string;
  authorName: string;
  createdAt: Date;
}

export interface Attachment {
  id: number;
  ticketId: number;
  storedName: string;
  originalName: string;
  mimeType: string;
}

export interface AutomationRule {
  id: number;
  name: string;
  condition: string;
  setPriority: string;
}

const priority = z.enum(["low", "normal", "high", "urgent"]);
const status = z.enum(["open", "pending", "closed"]);

export const idSchema = z.coerce.number().int().positive();

export const loginSchema = z.object({
  email: z.string().email().toLowerCase(),
  password: z.string().min(1).max(200),
});

export const registerSchema = loginSchema.extend({
  name: z.string().min(1).max(120),
  password: z.string().min(10).max(200),
});

export const forgotSchema = loginSchema.pick({ email: true });

export const resetSchema = registerSchema.pick({ email: true, password: true }).extend({
  code: z.string().length(6),
});

export const themeSchema = z.object({ theme: z.enum(["light", "dark"]) });

export const ticketListSchema = z.object({
  status: status.optional(),
  sort: z.string().default("updated"),
});

export const newTicketSchema = z.object({
  subject: z.string().min(3).max(200),
  body: z.string().min(1).max(20_000),
  priority: priority.default("normal"),
});

export const ticketUpdateSchema = z.object({
  status,
  priority,
  assigneeId: z.number().int().positive().nullable(),
});

export const commentSchema = z.object({
  body: z.string().min(1).max(20_000),
  internal: z.boolean().default(false),
});

export const bulkCloseSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(100),
});

export const ruleSchema = z.object({
  name: z.string().min(1).max(120),
  condition: z.string().min(1).max(500),
  setPriority: priority,
});

export const staffUserSchema = z.object({
  role: z.enum(["customer", "agent", "admin"]),
  teamId: z.number().int().positive().nullable(),
});

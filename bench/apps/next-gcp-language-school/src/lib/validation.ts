import { randomBytes } from 'node:crypto';
import { z } from 'zod';

const DAY_MS = 24 * 60 * 60 * 1000;

export const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;

const email = z
  .email()
  .max(200)
  .transform((value) => value.toLowerCase());
const newPassword = z.string().min(10).max(200);

export const signInInput = z.object({ email, password: z.string().min(1).max(200) });

export const registerInput = z.object({
  name: z.string().trim().min(2).max(80),
  email,
  password: newPassword,
});

export const resetRequestInput = z.object({ email });

export const resetConfirmInput = z.object({
  email,
  code: z.string().regex(/^\d{6}$/),
  password: newPassword,
});

export const giftInput = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9-]{8,24}$/)
    .default(() => `GIFT-${randomBytes(5).toString('hex').toUpperCase()}`),
  credits: z.coerce.number().int().min(1).max(40),
  usesLeft: z.coerce.number().int().min(1).max(200).default(1),
  expiresAt: z.coerce.date().default(new Date(Date.now() + 90 * DAY_MS)),
});

export const lessonInput = z.object({
  title: z.string().trim().min(3).max(120),
  language: z.string().trim().min(2).max(40),
  level: z.enum(LEVELS),
  description: z.string().trim().max(5000),
  startsAt: z.coerce.date(),
  minutes: z.coerce.number().int().min(15).max(240),
  seatsLeft: z.coerce.number().int().min(1).max(60),
  creditCost: z.coerce.number().int().min(1).max(10),
  notes: z.string().trim().max(5000).default(''),
  notesPasscode: z.string().trim().min(4).max(40),
  materialKey: z.string().trim().max(200).optional(),
  teacherId: z.cuid(),
});

export const teacherInviteInput = z.object({ name: z.string().trim().min(2).max(80), email });

export const teacherProfileInput = z.object({
  bio: z.string().trim().max(3000).default(''),
  calendarUrl: z
    .url({ protocol: /^https?$/ })
    .max(500)
    .optional(),
});

export const attendanceInput = z.object({
  lessonId: z.cuid(),
  bookingIds: z.array(z.cuid()).min(1).max(60),
});

export const enrolmentInput = z.object({
  employees: z
    .array(z.object({ email, credits: z.number().int().min(1).max(20) }))
    .min(1)
    .max(100),
});

/** Form fields that were left empty count as not filled in. */
export function filledFields(form: FormData) {
  return Object.fromEntries([...form].filter(([, value]) => value !== ''));
}

const PLACEHOLDER_ORIGIN = 'https://school.invalid';

export function safeReturnPath(value: unknown, fallback = '/account') {
  if (typeof value !== 'string' || !URL.canParse(value, PLACEHOLDER_ORIGIN)) return fallback;
  const url = new URL(value, PLACEHOLDER_ORIGIN);
  if (url.origin !== PLACEHOLDER_ORIGIN || url.pathname.startsWith('//')) return fallback;
  return url.pathname + url.search;
}

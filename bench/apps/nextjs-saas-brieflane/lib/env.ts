import 'server-only';
import { z } from 'zod';

const schema = z.object({
  SITE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  STRIPE_SECRET_KEY: z.string().min(1),
  STRIPE_WEBHOOK_SECRET: z.string().min(1),
  RESEND_API_KEY: z.string().min(1),
  MAIL_FROM: z.string().min(1),
  CONTACT_INBOX: z.email(),
  DIGEST_KEY: z.string().optional(),
  PURGE_KEY: z.string().optional(),
});

export const env = schema.parse(process.env);

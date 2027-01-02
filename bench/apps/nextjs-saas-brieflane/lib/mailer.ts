import 'server-only';
import { Resend } from 'resend';
import { env } from './env';

const resend = new Resend(env.RESEND_API_KEY);

const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => entities[char]);

export function layout(heading: string, body: string) {
  return `<div style="font-family:Georgia,serif;max-width:560px;margin:auto">
    <h1 style="font-size:20px">${heading}</h1>
    ${body}
    <p style="color:#777">Brieflane, briefs your team will read</p>
  </div>`;
}

export async function sendMail(mail: { to: string; subject: string; html: string; replyTo?: string }) {
  const { error } = await resend.emails.send({ from: env.MAIL_FROM, ...mail });
  if (error) throw new Error(`Mail was not accepted: ${error.name}`);
}

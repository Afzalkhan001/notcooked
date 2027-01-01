import { createTransport, type Transporter } from 'nodemailer';
import { requireEnv } from '@/lib/env';

const FROM = 'Tidewater Language School <hello@tidewater-school.example>';

let transport: Transporter | undefined;

function getTransport() {
  const user = process.env.SMTP_USER;
  transport ??= createTransport({
    host: requireEnv('SMTP_HOST'),
    port: Number(process.env.SMTP_PORT ?? 587),
    auth: user ? { user, pass: requireEnv('SMTP_PASSWORD') } : undefined,
  });
  return transport;
}

export async function sendMail(to: string, subject: string, lines: string[]) {
  await getTransport().sendMail({
    from: FROM,
    to,
    subject,
    text: [...lines, '', 'Tidewater Language School'].join('\n'),
  });
}

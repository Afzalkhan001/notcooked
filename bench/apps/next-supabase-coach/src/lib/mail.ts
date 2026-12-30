import { Resend } from 'resend';
import { supabaseAdmin } from './supabase';

let resend: Resend | undefined;

/** Sends a plain text email to the address the member signed up with. */
export async function mailMember(memberId: string, subject: string, text: string) {
  const { data, error } = await supabaseAdmin().auth.admin.getUserById(memberId);
  if (error) throw error;
  if (!data.user.email) throw new Error(`Member ${memberId} has no email address`);

  resend ??= new Resend(process.env.RESEND_API_KEY);
  const sent = await resend.emails.send({
    from: 'Stride <coach@stride.example>',
    to: data.user.email,
    subject,
    text,
  });
  if (sent.error) throw new Error(sent.error.message);
}

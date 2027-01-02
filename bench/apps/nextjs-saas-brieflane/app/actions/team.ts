'use server';

import { createHash, randomBytes } from 'node:crypto';
import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { currentMember, requireUser } from '@/lib/auth';
import { escapeHtml, layout, sendMail } from '@/lib/mailer';
import { allow } from '@/lib/rateLimit';
import { serviceClient } from '@/lib/supabase';

const inviteForm = z.object({
  workspaceId: z.uuid(),
  email: z.email(),
  note: z.string().trim().max(600).default(''),
});

export async function inviteTeammate(form: FormData) {
  const user = await requireUser();
  const input = inviteForm.parse(Object.fromEntries(form));
  if (!(await allow(`invite:${user.id}`, 20, 3600))) return { error: 'Too many invites, try again in an hour.' };

  const admin = serviceClient();
  const { data: workspace } = await admin
    .from('workspaces')
    .select('id, name')
    .eq('id', input.workspaceId)
    .eq('owner_id', user.id)
    .maybeSingle();
  if (!workspace) return { error: 'Workspace not found.' };

  const token = randomBytes(32).toString('base64url');
  const { error } = await admin.from('invites').insert({
    workspace_id: workspace.id,
    email: input.email.toLowerCase(),
    token_hash: createHash('sha256').update(token).digest('hex'),
    expires_at: new Date(Date.now() + 3 * 86_400_000).toISOString(),
  });
  if (error) return { error: 'The invite could not be saved.' };

  const incoming = await headers();
  const joinUrl = `https://${incoming.get('host')}/join?token=${token}`;
  const intro = `<p>You have been invited to ${escapeHtml(workspace.name)}.</p>`;
  const note = input.note ? `<blockquote>${input.note.replace(/\n/g, '<br>')}</blockquote>` : '';
  await sendMail({
    to: input.email,
    subject: 'You have been invited to Brieflane',
    html: layout('Join your team', `${intro}${note}<p><a href="${joinUrl}">Accept the invite</a></p>`),
  });
  return { ok: true };
}

const renameForm = z.object({ workspaceId: z.uuid(), name: z.string().trim().min(2).max(60) });

export async function renameWorkspace(form: FormData) {
  const member = await currentMember();
  const input = renameForm.parse(Object.fromEntries(form));
  const { error } = await serviceClient()
    .from('workspaces')
    .update({ name: input.name })
    .eq('id', input.workspaceId)
    .eq('owner_id', member.id);
  if (error) return { error: 'The name could not be saved.' };
  revalidatePath('/team');
  return { ok: true };
}

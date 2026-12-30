'use server';
// Everything the pages can change. Each action finds out who is calling, then runs as that person, so
// row-level security decides whether it is allowed.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import * as z from 'zod';
import { appUrl, endSession, hash, requireUser, secret, withinRate } from '@/lib/auth';
import { asSystem, asUser } from '@/lib/db';

export interface FormState {
  error?: string;
  /** What was typed, to put back after an error: React clears the form. */
  typed?: { name: string; repo: string };
  /** Shown once and never stored. */
  secret?: string;
}

const id = z.uuid();
const NOT_ALLOWED = 'Only an owner of this project can do that.';

export async function signOut(): Promise<void> {
  await endSession();
  redirect('/');
}

export async function createProject(_: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  const input = z
    .object({ name: z.string().trim().min(1, 'Give the project a name.').max(80), repo: z.union([z.literal(''), z.string().trim().regex(/^[\w.-]{1,100}\/[\w.-]{1,100}$/, 'Write the repository as owner/name.')]) })
    .safeParse({ name: form.get('name'), repo: form.get('repo') ?? '' });
  const typed = { name: String(form.get('name') ?? ''), repo: String(form.get('repo') ?? '') };
  if (!input.success) return { error: input.error.issues[0]!.message, typed };
  if (!(await withinRate(`project:${user.id}`, 30, 3600))) return { error: 'That is a lot of projects. Try again in an hour.', typed };
  const [project] = await asUser(user.id, (q) => q<{ id: string }>('insert into notcooked.projects (name, repo, created_by) values ($1, $2, $3) returning id', [input.data.name, input.data.repo || null, user.id]));
  redirect(`/projects/${project!.id}`);
}

export async function createToken(_: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  const input = z.object({ project: id, name: z.string().trim().min(1).max(60) }).safeParse({ project: form.get('project'), name: form.get('name') });
  if (!input.success) return { error: 'Say what the token is for.' };
  const token = secret('kp');
  try {
    await asUser(user.id, (q) => q('insert into notcooked.project_tokens (project_id, name, token_hash, created_by) values ($1, $2, $3, $4)', [input.data.project, input.data.name, hash(token), user.id]));
  } catch (err) {
    return refused(err);
  }
  revalidatePath(`/projects/${input.data.project}/settings`);
  return { secret: token };
}

export async function revokeToken(form: FormData): Promise<void> {
  const user = await requireUser();
  const [project, token] = [id.parse(form.get('project')), id.parse(form.get('token'))];
  await asUser(user.id, (q) => q('delete from notcooked.project_tokens where id = $1 and project_id = $2', [token, project]));
  revalidatePath(`/projects/${project}/settings`);
}

export async function createInvite(_: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  const project = id.safeParse(form.get('project'));
  if (!project.success) return { error: NOT_ALLOWED };
  const token = secret('inv');
  try {
    await asUser(user.id, (q) => q(`insert into notcooked.invites (token_hash, project_id, created_by, expires_at) values ($1, $2, $3, now() + interval '7 days')`, [hash(token), project.data, user.id]));
  } catch (err) {
    return refused(err);
  }
  revalidatePath(`/projects/${project.data}/settings`);
  return { secret: `${appUrl()}/invite/${token}` };
}

export async function cancelInvites(form: FormData): Promise<void> {
  const user = await requireUser();
  const project = id.parse(form.get('project'));
  await asUser(user.id, (q) => q('delete from notcooked.invites where project_id = $1', [project]));
  revalidatePath(`/projects/${project}/settings`);
}

export async function acceptInvite(form: FormData): Promise<void> {
  const user = await requireUser();
  const [joined] = await asUser(user.id, (q) => q<{ project: string | null }>('select notcooked.accept_invite($1) as project', [hash(String(form.get('invite') ?? ''))]));
  redirect(joined?.project ? `/projects/${joined.project}` : '/projects');
}

export async function removeMember(form: FormData): Promise<void> {
  const user = await requireUser();
  const [project, member] = [id.parse(form.get('project')), id.parse(form.get('member'))];
  await asUser(user.id, (q) => q('delete from notcooked.members where project_id = $1 and user_id = $2', [project, member]));
  if (member === user.id) redirect('/projects');
  revalidatePath(`/projects/${project}/settings`);
}

export async function deleteProject(_: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  const project = id.safeParse(form.get('project'));
  if (!project.success) return { error: NOT_ALLOWED };
  const [gone] = await asUser(user.id, (q) => q('delete from notcooked.projects where id = $1 and name = $2 returning id', [project.data, String(form.get('confirm') ?? '')]));
  if (!gone) return { error: 'The name does not match, so nothing was deleted.' };
  redirect('/projects');
}

/** Ends every connection this person gave to one app. */
export async function disconnectApp(form: FormData): Promise<void> {
  const user = await requireUser();
  await asSystem((q) => q('delete from notcooked.oauth_tokens where user_id = $1 and client_id = $2', [user.id, String(form.get('client') ?? '')]));
  revalidatePath('/account');
}

/** Postgres 42501: row-level security said no. */
function refused(err: unknown): FormState {
  if ((err as { code?: string }).code === '42501') return { error: NOT_ALLOWED };
  throw err;
}

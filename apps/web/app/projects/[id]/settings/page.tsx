import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cancelInvites, removeMember, revokeToken } from '@/app/actions';
import { DeleteProject, NewInvite, NewToken } from '@/components/forms';
import { When } from '@/components/ui';
import { appUrl, requireUser } from '@/lib/auth';
import { asUser, isUuid } from '@/lib/db';

export const metadata: Metadata = { title: 'Tokens and members' };

export default async function Settings({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser(`/projects/${id}/settings`);
  if (!isUuid(id)) notFound();
  const data = await asUser(user.id, async (q) => {
    const [project] = await q<{ name: string; owner: boolean }>('select name, notcooked.is_owner(id) as owner from notcooked.projects where id = $1', [id]);
    if (!project) return undefined;
    return {
      project,
      members: await q<{ id: string; login: string; role: string }>('select u.id, u.login, m.role from notcooked.members m join notcooked.users u on u.id = m.user_id where m.project_id = $1 order by m.role desc, u.login', [id]),
      // Empty for people who are not owners: row-level security hides both.
      tokens: await q<{ id: string; name: string; created_at: Date; last_used_at: Date | null }>('select id, name, created_at, last_used_at from notcooked.project_tokens where project_id = $1 order by created_at', [id]),
      invites: (await q<{ n: number }>('select count(*)::int as n from notcooked.invites where project_id = $1 and expires_at > now()', [id]))[0]!.n,
    };
  });
  if (!data) notFound();
  const { project, members, tokens, invites } = data;
  const owners = members.filter((m) => m.role === 'owner').length;

  return (
    <div className="stack">
      <div>
        <Link href={`/projects/${id}`} className="small">
          Back to {project.name}
        </Link>
        <h1>{project.owner ? 'Tokens and members' : 'Members'}</h1>
      </div>

      {project.owner && (
        <section aria-labelledby="tokens">
          <h2 id="tokens">Tokens</h2>
          <p className="muted">A token lets the command line or GitHub Actions upload scans and share claims for this project only.</p>
          {tokens.length > 0 && (
            <ul className="list panel">
              {tokens.map((t) => (
                <li key={t.id}>
                  <div className="grow">
                    <span className="name">{t.name}</span>
                    <div className="muted small">
                      Created <When date={t.created_at} />
                      {t.last_used_at ? (
                        <>
                          , last used <When date={t.last_used_at} />
                        </>
                      ) : (
                        ', never used'
                      )}
                    </div>
                  </div>
                  <form action={revokeToken}>
                    <input type="hidden" name="project" value={id} />
                    <input type="hidden" name="token" value={t.id} />
                    <button className="btn quiet">
                      Revoke<span className="sr"> {t.name}</span>
                    </button>
                  </form>
                </li>
              ))}
            </ul>
          )}
          <div className="panel pad">
            <NewToken projectId={id} />
          </div>
          <details>
            <summary>Upload from GitHub Actions</summary>
            <div className="stack-tight">
              <p>Save the token as a repository secret named NOTCOOKED_TOKEN, then give these inputs to the NotCooked action.</p>
              <pre>{`with:\n  notcooked-url: ${appUrl()}\n  notcooked-token: \${{ secrets.NOTCOOKED_TOKEN }}`}</pre>
            </div>
          </details>
        </section>
      )}

      <section aria-labelledby="members">
        <h2 id="members">Members</h2>
        <ul className="list panel">
          {members.map((m) => (
            <li key={m.id}>
              <div className="grow">
                <span className="name">{m.login}</span>
                {m.id === user.id && <span className="muted"> (you)</span>}
              </div>
              <span className="muted small">{m.role === 'owner' ? 'Owner' : 'Member'}</span>
              {(project.owner || m.id === user.id) && !(m.role === 'owner' && owners === 1) && (
                <form action={removeMember}>
                  <input type="hidden" name="project" value={id} />
                  <input type="hidden" name="member" value={m.id} />
                  <button className="btn quiet">
                    {m.id === user.id ? 'Leave project' : 'Remove'}
                    {m.id !== user.id && <span className="sr"> {m.login}</span>}
                  </button>
                </form>
              )}
            </li>
          ))}
        </ul>
        {project.owner && <NewInvite projectId={id} />}
        {project.owner && invites > 0 && (
          <form action={cancelInvites} className="row">
            <input type="hidden" name="project" value={id} />
            <span className="muted">
              {invites} open invite {invites === 1 ? 'link' : 'links'}.
            </span>
            <button className="link">Cancel {invites === 1 ? 'it' : 'all'}</button>
          </form>
        )}
      </section>

      {project.owner && (
        <section aria-labelledby="delete">
          <h2 id="delete">Delete this project</h2>
          <p className="muted">This removes its scans, findings, tokens and claims for everyone. It cannot be undone. Your repository is not touched.</p>
          <DeleteProject projectId={id} name={project.name} />
        </section>
      )}
    </div>
  );
}

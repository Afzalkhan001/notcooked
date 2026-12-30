import type { Metadata } from 'next';
import { disconnectApp } from '@/app/actions';
import { CopyBox } from '@/components/forms';
import { When } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { asSystem } from '@/lib/db';
import { mcpUrl } from '@/lib/oauth';

export const metadata: Metadata = { title: 'Connections' };

export default async function Account() {
  const user = await requireUser('/account');
  // OAuth tables are closed to notcooked_app, so this reads them as the system, limited to this person's own rows.
  const apps = await asSystem((q) =>
    q<{ client_id: string; name: string; since: Date }>(
      `select t.client_id, c.name, max(t.created_at) as since from notcooked.oauth_tokens t join notcooked.oauth_clients c on c.id = t.client_id
       where t.user_id = $1 and t.expires_at > now() and t.used_at is null group by 1, 2 order by 3 desc`,
      [user.id],
    ),
  );
  return (
    <div className="stack">
      <h1>Connections</h1>
      <section aria-labelledby="add">
        <h2 id="add">Ask about your projects from a chat app</h2>
        <p>Add this address as a custom connector in Claude or ChatGPT. You sign in here and approve it once. The app can read findings, claims and conventions. It cannot change anything, and NotCooked has no source code to show it.</p>
        <div className="panel pad">
          <CopyBox text={mcpUrl()} label="Connector address" />
        </div>
      </section>
      <section aria-labelledby="apps">
        <h2 id="apps">Connected apps</h2>
        {apps.length ? (
          <ul className="list panel">
            {apps.map((a) => (
              <li key={a.client_id}>
                <div className="grow">
                  <span className="name">{a.name}</span>
                  <div className="muted small">
                    Last renewed <When date={a.since} />
                  </div>
                </div>
                <form action={disconnectApp}>
                  <input type="hidden" name="client" value={a.client_id} />
                  <button className="btn quiet">
                    Disconnect<span className="sr"> {a.name}</span>
                  </button>
                </form>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">None yet.</p>
        )}
      </section>
    </div>
  );
}

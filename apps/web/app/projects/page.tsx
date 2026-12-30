import type { Metadata } from 'next';
import Link from 'next/link';
import { NewProject } from '@/components/forms';
import { SeverityLabel, When } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { listProjects } from '@/lib/data';
import { asUser } from '@/lib/db';

export const metadata: Metadata = { title: 'Projects' };

export default async function Projects() {
  const user = await requireUser('/projects');
  const projects = await asUser(user.id, listProjects);
  return (
    <div className="stack">
      <h1>Projects</h1>
      {projects.length > 0 && (
        <ul className="list panel">
          {projects.map((p) => (
            <li key={p.id}>
              <div className="grow">
                <Link href={`/projects/${p.id}`} className="name">
                  {p.name}
                </Link>
                {p.repo && <div className="muted small">{p.repo}</div>}
              </div>
              {p.scanned_at ? (
                <>
                  {!!p.critical && <SeverityLabel severity="critical" count={p.critical} />}
                  {!!p.high && <SeverityLabel severity="high" count={p.high} />}
                  <span className="name">{p.score}/100</span>
                  <span className="muted small">
                    <When date={p.scanned_at} />
                  </span>
                </>
              ) : (
                <span className="muted small">Not scanned yet</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <section aria-labelledby="new">
        <h2 id="new">{projects.length ? 'Add a project' : 'Add your first project'}</h2>
        <div className="panel pad">
          <NewProject />
        </div>
      </section>
    </div>
  );
}

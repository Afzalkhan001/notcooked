import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ScoreTrend } from '@/components/score-trend';
import { Rich, SeverityLabel, verdict, When } from '@/components/ui';
import { appUrl, requireUser } from '@/lib/auth';
import { getBrain, listClaims, listFindings, listScans, mainBranch, SEVERITIES, type Severity } from '@/lib/data';
import { asUser, isUuid } from '@/lib/db';

export const metadata: Metadata = { title: 'Project' };

const SHOWN = 100;

export default async function Project({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const query = await searchParams;
  const user = await requireUser(`/projects/${id}`);
  if (!isUuid(id)) notFound();
  const data = await asUser(user.id, async (q) => {
    const [project] = await q<{ name: string; repo: string | null; owner: boolean }>('select name, repo, notcooked.is_owner(id) as owner from notcooked.projects where id = $1', [id]);
    if (!project) return undefined;
    const scans = await listScans(q, id, 200);
    const branches = [...new Set(scans.map((s) => s.branch))];
    const branch = query.branch !== undefined && branches.includes(query.branch) ? query.branch : mainBranch(scans);
    const history = scans.filter((s) => s.branch === branch).slice(0, 40);
    return { project, branches, branch, history, findings: history[0] ? await listFindings(q, history[0].id) : [], claims: await listClaims(q, id), brain: await getBrain(q, id) };
  });
  if (!data) notFound();
  const { project, branches, branch, history, findings, claims, brain } = data;
  const scan = history[0];
  const severity = SEVERITIES.find((s) => s === query.severity);
  const matching = findings.filter((f) => !severity || f.severity === severity);
  const shown = query.all ? matching : matching.slice(0, SHOWN);
  const link = (change: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    for (const [k, v] of Object.entries({ branch: query.branch, severity, ...change })) if (v) next.set(k, v);
    return `/projects/${id}${next.size ? `?${next}` : ''}`;
  };

  return (
    <div className="stack">
      <div className="head">
        <div>
          <h1>{project.name}</h1>
          {project.repo && (
            <a className="small" href={`https://github.com/${project.repo}`} rel="noreferrer">
              {project.repo}
            </a>
          )}
        </div>
        <Link className="btn quiet" href={`/projects/${id}/settings`}>
          {project.owner ? 'Tokens and members' : 'Members'}
        </Link>
      </div>

      {branches.length > 1 && (
        <nav className="filters" aria-label="Branch">
          {branches.map((b) => (
            <Link key={b ?? ''} href={link({ branch: b ?? undefined, severity: undefined })} aria-current={b === branch ? 'page' : undefined}>
              {b ?? 'No branch'}
            </Link>
          ))}
        </nav>
      )}

      {!scan ? (
        <section>
          <h2>Send the first scan</h2>
          <div className="panel pad stack-tight">
            <p>
              {project.owner ? (
                <>
                  Create a token under <Link href={`/projects/${id}/settings`}>Tokens and members</Link>, then run this in the project folder. The first command asks for the token.
                </>
              ) : (
                'Ask an owner of this project for a token, then run this in the project folder. The first command asks for the token.'
              )}
            </p>
            <pre>{`notcooked link ${appUrl()}\nnotcooked push`}</pre>
            <p className="muted small">Only findings are uploaded. Your source files stay on your machine.</p>
          </div>
        </section>
      ) : (
        <>
          <div className="split">
            <section>
              <h2>Latest scan</h2>
              <div className="score">
                <b>{scan.score}</b>
                <span className="muted">out of 100</span>
              </div>
              <p>{verdict(scan)}</p>
              <p className="muted small">
                <When date={scan.created_at} />
                {scan.branch && ` · ${scan.branch}`}
                {scan.commit_sha && ` · ${scan.commit_sha.slice(0, 7)}`}
                {` · ${scan.files} files`}
                {scan.suppressed > 0 && ` · ${scan.suppressed} accepted with a reason`}
              </p>
            </section>
            <section>
              <h2>
                Score, last {history.length} {history.length === 1 ? 'scan' : 'scans'}
              </h2>
              <div className="panel pad">
                <ScoreTrend
                  points={[...history].reverse().map((s) => ({
                    id: s.id,
                    score: s.score,
                    when: s.created_at.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }),
                    day: s.created_at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }),
                    commit: s.commit_sha?.slice(0, 7),
                  }))}
                />
              </div>
              <details>
                <summary>All scans in a table</summary>
                <div className="scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>When</th>
                        <th>Commit</th>
                        <th className="num">Score</th>
                        <th className="num">New</th>
                        <th className="num">Fixed</th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.map((s) => (
                        <tr key={s.id}>
                          <td>
                            <When date={s.created_at} />
                          </td>
                          <td>{s.commit_sha?.slice(0, 7) ?? 'none'}</td>
                          <td className="num">{s.score}</td>
                          <td className="num">{s.new_findings}</td>
                          <td className="num">{s.fixed_findings}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </section>
          </div>

          <section aria-labelledby="findings">
            <h2 id="findings">Findings</h2>
            {findings.length > 0 && (
              <nav className="filters" aria-label="Severity">
                <Link href={link({ severity: undefined })} aria-current={!severity ? 'page' : undefined}>
                  All {findings.length}
                </Link>
                {SEVERITIES.filter((s) => scan[s] > 0).map((s: Severity) => (
                  <Link key={s} href={link({ severity: s })} aria-current={severity === s ? 'page' : undefined}>
                    <SeverityLabel severity={s} count={scan[s]} />
                  </Link>
                ))}
              </nav>
            )}
            <div className="panel">
              {shown.map((f, i) => (
                <article className="finding" key={i}>
                  <SeverityLabel severity={f.severity} />
                  <div className="body">
                    <p className="name">
                      <Rich text={f.message} />
                    </p>
                    <p>
                      <Rich text={f.fix} />
                    </p>
                    <p className="muted small">
                      <code>
                        {f.file}:{f.line}
                      </code>{' '}
                      · {f.rule}
                    </p>
                  </div>
                </article>
              ))}
              {!shown.length && <p className="pad muted">Nothing to fix in this scan.</p>}
            </div>
            {shown.length < matching.length && <Link href={link({ all: '1' })}>Show all {matching.length} findings</Link>}
          </section>
        </>
      )}

      <section aria-labelledby="claims">
        <h2 id="claims">Who is changing what</h2>
        {claims.length ? (
          <ul className="list panel">
            {claims.map((c) => (
              <li key={c.id}>
                <div className="grow">
                  <span className="name">{c.label ?? c.agent}</span>
                  <div>
                    <code>{c.paths.join(', ')}</code>
                  </div>
                </div>
                <span className="muted small">
                  {c.reason} · until <When date={c.expires_at} />
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Nobody is holding any files. Claims appear here while agents and teammates with NotCooked linked are editing.</p>
        )}
      </section>

      {brain && (
        <section aria-labelledby="brain">
          <h2 id="brain">Conventions and decisions</h2>
          <div className="panel pad stack-tight">
            {brain.conventions.length > 0 && (
              <ul className="plain">
                {brain.conventions.map((c, i) => (
                  <li key={i}>
                    <Rich text={c} />
                  </li>
                ))}
              </ul>
            )}
            {[...brain.decisions].reverse().map((d, i) => (
              <p key={i}>
                <span className="name">{d.title}</span> <span className="muted small">{d.date}</span>
                <br />
                <Rich text={d.reason} />
              </p>
            ))}
            {!brain.conventions.length && !brain.decisions.length && <p className="muted">None written yet.</p>}
          </div>
        </section>
      )}
    </div>
  );
}

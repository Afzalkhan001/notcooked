import { redirect } from 'next/navigation';
import { SignIn } from '@/components/sign-in';
import { currentUser, safePath } from '@/lib/auth';

const ERRORS: Record<string, string> = {
  signin: 'GitHub sign-in did not finish. Try again.',
  setup: 'GitHub sign-in is not set up on this server. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.',
  busy: 'Too many sign-in attempts. Wait a few minutes and try again.',
  name: 'Use letters, digits and hyphens for the name.',
};

const SAMPLE = `$ notcooked scan

CRITICAL  components/SuspendMemberButton.tsx:12
  The Supabase service-role key reaches the browser.
  Fix: move this call into a server route.

HIGH  supabase/migrations/0004_messages.sql:3
  public.messages has no row-level security.
  Fix: enable it, then add a policy per action.`;

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { next, error } = await searchParams;
  if (await currentUser()) redirect(safePath(next));
  return (
    <>
      <div className="hero">
        <div className="stack">
          <h1>See what your AI got wrong before you launch</h1>
          <p className="lead">NotCooked checks AI-written code for open databases, leaked keys, missing sign-in checks and made-up packages. This dashboard keeps the results for you and your team.</p>
          {error && (
            <p className="note bad" role="alert">
              {ERRORS[error] ?? ERRORS.signin}
            </p>
          )}
          <SignIn next={safePath(next)} />
        </div>
        <figure className="panel" aria-label="Example scan output">
          <pre>{SAMPLE}</pre>
        </figure>
      </div>
      <div className="facts">
        <div>
          <h2>Your code stays with you</h2>
          <p className="muted">Scans run on your machine or in GitHub Actions. Only findings are uploaded: the rule, file, line, explanation and fix.</p>
        </div>
        <div>
          <h2>Agents that share a repo</h2>
          <p className="muted">See which agent or teammate is changing which files, across machines, before two of them edit the same one.</p>
        </div>
        <div>
          <h2>Ask from your chat app</h2>
          <p className="muted">Connect Claude or ChatGPT and ask whether your project is safe to launch.</p>
        </div>
      </div>
    </>
  );
}

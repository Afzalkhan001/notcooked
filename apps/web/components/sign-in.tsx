import { devLogin, githubReady } from '@/lib/auth';

/** `next` must already be a checked path on this site. */
export function SignIn({ next }: { next: string }) {
  return (
    <div className="stack">
      {(githubReady() || !devLogin()) && (
        <div>
          {/* A full page load on purpose: this leaves the site. */}
          <a className="btn" href={`/auth/github?next=${encodeURIComponent(next)}`}>
            Sign in with GitHub
          </a>
          <p className="muted small">NotCooked only learns your GitHub name and picture. It cannot see your repositories.</p>
        </div>
      )}
      {devLogin() && (
        <form action="/auth/dev" method="post" className="row">
          <input type="hidden" name="next" value={next} />
          <label>
            Development sign-in
            <input name="login" defaultValue="dev" required pattern="[A-Za-z0-9\-]{1,39}" autoComplete="off" />
          </label>
          <button className="btn quiet">Sign in</button>
        </form>
      )}
    </div>
  );
}

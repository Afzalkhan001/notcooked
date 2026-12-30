import { login, resetPassword } from "./actions";

type Search = Promise<{ next?: string; reset?: string; error?: string }>;

export default async function LoginPage({ searchParams }: { searchParams: Search }) {
  const { next, reset, error } = await searchParams;

  if (reset) {
    return (
      <form action={resetPassword}>
        <h1>Choose a new password</h1>
        <input type="hidden" name="token" value={reset} />
        <input type="password" name="password" minLength={10} required />
        <button type="submit">Save password</button>
      </form>
    );
  }

  return (
    <form action={login}>
      <h1>Sign in</h1>
      {error === "limit" && <p role="alert">Too many attempts. Try again in a minute.</p>}
      {error === "invalid" && <p role="alert">Email or password is incorrect.</p>}
      <input type="hidden" name="next" value={next ?? ""} />
      <label>
        Email <input type="email" name="email" required />
      </label>
      <label>
        Password <input type="password" name="password" required />
      </label>
      <button type="submit">Sign in</button>
    </form>
  );
}

import { useRouter } from "next/router";
import Link from "next/link";
import Layout from "~/components/Layout";

export default function LoginPage() {
  const { query } = useRouter();
  const next = typeof query.next === "string" ? query.next : "";

  return (
    <Layout title="Sign in">
      {query.failed && <p role="alert">Wrong email or password.</p>}
      <form method="post" action="/api/auth/login">
        <input type="hidden" name="next" value={next} />
        <label>
          Email <input name="email" type="email" required />
        </label>
        <label>
          Password <input name="password" type="password" required />
        </label>
        <button type="submit">Sign in</button>
      </form>
      <Link href="/reset-password">Forgot your password?</Link>
    </Layout>
  );
}

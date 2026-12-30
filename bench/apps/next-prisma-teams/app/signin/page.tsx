import { redirect } from "next/navigation";
import { auth, signIn } from "@/auth";
import { toInternalPath } from "@/lib/safe-path";

type Props = { searchParams: Promise<{ callbackUrl?: string }> };

export default async function SignInPage({ searchParams }: Props) {
  const { callbackUrl } = await searchParams;
  const destination = toInternalPath(callbackUrl);

  const session = await auth();
  if (session) {
    redirect(destination);
  }

  return (
    <section>
      <h1>Sign in to TeamTrack</h1>
      {(["github", "google"] as const).map((provider) => (
        <form
          key={provider}
          action={async () => {
            "use server";
            await signIn(provider, { redirectTo: destination });
          }}
        >
          <button type="submit">Continue with {provider === "github" ? "GitHub" : "Google"}</button>
        </form>
      ))}
    </section>
  );
}

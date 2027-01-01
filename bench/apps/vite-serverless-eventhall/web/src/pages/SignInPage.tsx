import { confirmSignUp, signIn, signUp } from "aws-amplify/auth";
import { useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { messageOf } from "../lib/format";

type Step = "sign-in" | "sign-up" | "confirm";

const TITLES: Record<Step, string> = {
  "sign-in": "Sign in",
  "sign-up": "Make an account",
  confirm: "Check your mailbox",
};

function pageAfterSignIn(next: string | null): string {
  if (next && URL.canParse(next, window.location.origin)) {
    const target = new URL(next, window.location.origin);
    if (target.origin === window.location.origin) return target.href;
  }
  return "/account";
}

export function SignInPage() {
  const [params] = useSearchParams();
  const [step, setStep] = useState<Step>("sign-in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");

  async function enter() {
    const { nextStep } = await signIn({ username: email, password });
    if (nextStep.signInStep === "CONFIRM_SIGN_UP") return setStep("confirm");
    window.location.assign(pageAfterSignIn(params.get("next")));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = new FormData(event.currentTarget).get("code");
    setMessage("");
    try {
      if (step === "sign-in") {
        await enter();
      } else if (step === "sign-up") {
        await signUp({ username: email, password, options: { userAttributes: { email } } });
        setStep("confirm");
      } else {
        await confirmSignUp({ username: email, confirmationCode: String(code) });
        await enter();
      }
    } catch (error) {
      setMessage(messageOf(error));
    }
  }

  return (
    <>
      <h1>{TITLES[step]}</h1>
      <form onSubmit={submit}>
        {step === "confirm" ? (
          <label>
            Code from the mail <input name="code" inputMode="numeric" autoComplete="one-time-code" required />
          </label>
        ) : (
          <>
            <label>
              E-mail
              <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
            </label>
            <label>
              Password
              <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} required />
            </label>
          </>
        )}
        <button>Continue</button>
        {message && <p className="error">{message}</p>}
      </form>
      {step === "sign-in" && (
        <button type="button" className="plain" onClick={() => setStep("sign-up")}>
          I have no account yet
        </button>
      )}
    </>
  );
}

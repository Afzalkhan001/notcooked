import { useState, type FormEvent } from "react";
import Layout from "~/components/Layout";

export default function ResetPasswordPage() {
  const [email, setEmail] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [message, setMessage] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const response = await fetch(codeSent ? "/api/auth/reset-password" : "/api/auth/forgot-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, code: form.get("code"), password: form.get("password") }),
    });
    const data = await response.json();
    setMessage(data.message ?? data.error);
    if (response.ok) setCodeSent(true);
  }

  return (
    <Layout title="Reset your password">
      <form onSubmit={submit}>
        <label>
          Email <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        {codeSent && (
          <>
            <label>
              Code from the email <input name="code" inputMode="numeric" required />
            </label>
            <label>
              New password <input name="password" type="password" minLength={10} required />
            </label>
          </>
        )}
        <button type="submit">{codeSent ? "Save new password" : "Send me a code"}</button>
      </form>
      {message && <p>{message}</p>}
    </Layout>
  );
}

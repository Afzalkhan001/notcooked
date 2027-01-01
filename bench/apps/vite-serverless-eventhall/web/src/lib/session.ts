import { fetchAuthSession } from "aws-amplify/auth";
import { useEffect, useState } from "react";

interface Session {
  id: string;
  email: string;
  groups: string[];
  token: string;
}

export async function currentSession(): Promise<Session | null> {
  const { tokens } = await fetchAuthSession();
  const idToken = tokens?.idToken;
  if (!idToken) return null;

  const groups = idToken.payload["cognito:groups"];
  return {
    id: String(idToken.payload.sub),
    email: String(idToken.payload.email ?? ""),
    groups: Array.isArray(groups) ? groups.map(String) : [],
    token: idToken.toString(),
  };
}

export function useSession() {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    currentSession()
      .then(setSession)
      .catch(() => setSession(null))
      .finally(() => setLoading(false));
  }, []);

  return { session, loading };
}

import { GoogleAuthProvider, onAuthStateChanged, signInWithPopup, type User } from "firebase/auth";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { auth, callApi } from "./api";
import { ProPanel } from "./ProPanel";

interface Board {
  listings: { id: string; title: string; category: string; city: string }[];
  loadedAt: string;
  stale: boolean;
}

interface Estimate {
  lowUsd: number;
  highUsd: number;
  explanation: string;
}

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [problem, setProblem] = useState("");
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => onAuthStateChanged(auth, setUser), []);

  useEffect(() => {
    callApi<Board>("/jobs/board")
      .then(setBoard)
      .catch((error: Error) => setMessage(error.message));
  }, []);

  async function askEstimate() {
    setMessage("");
    try {
      setEstimate(await callApi<Estimate>("/jobs/estimate", { problem }));
    } catch (error) {
      setMessage((error as Error).message);
    }
  }

  async function improveNotes() {
    setMessage("");
    try {
      const { description } = await callApi<{ description: string }>("/jobs/describe", { notes: problem });
      setProblem(description);
    } catch (error) {
      setMessage((error as Error).message);
    }
  }

  return (
    <main>
      <h1>Home repairs near you</h1>
      {!user && <button onClick={() => signInWithPopup(auth, new GoogleAuthProvider())}>Sign in with Google</button>}
      {message && <p role="alert">{message}</p>}

      <section>
        <h2>What needs fixing?</h2>
        <textarea
          value={problem}
          onChange={(event) => setProblem(event.target.value)}
          placeholder="The kitchen tap drips all night"
        />
        <button onClick={askEstimate}>What would it cost?</button>
        {user && <button onClick={improveNotes}>Write it up for me</button>}
        {estimate && (
          <p>
            About ${estimate.lowUsd} to ${estimate.highUsd}. {estimate.explanation}
          </p>
        )}
      </section>

      <ProPanel signedIn={user !== null} onError={setMessage} />

      <section>
        <h2>Open jobs</h2>
        {board?.stale && <p>This list is from {new Date(board.loadedAt).toLocaleTimeString()}. New jobs may be missing.</p>}
        <ul>
          {board?.listings.map((job) => (
            <li key={job.id}>
              {job.title} ({job.category}, {job.city})
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

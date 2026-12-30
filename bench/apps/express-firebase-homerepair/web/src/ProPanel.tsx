import { useState } from "react";
import { callApi, uploadIdPhoto } from "./api";

interface Pro {
  id: string;
  displayName: string;
  trade: string;
  bio: string;
  verified: boolean;
  visitFeeCents: number;
}

interface Props {
  signedIn: boolean;
  onError: (message: string) => void;
}

export function ProPanel({ signedIn, onError }: Props) {
  const [city, setCity] = useState("");
  const [pros, setPros] = useState<Pro[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});

  async function attempt(action: () => Promise<void>) {
    onError("");
    try {
      await action();
    } catch (error) {
      onError((error as Error).message);
    }
  }

  const search = () =>
    attempt(async () => {
      const found = await callApi<{ pros: Pro[] }>(`/pros?city=${encodeURIComponent(city)}`);
      setPros(found.pros);
    });

  const ask = (pro: Pro) =>
    attempt(async () => {
      const question = window.prompt(`What do you want to know about ${pro.displayName}?`);
      if (!question) return;
      const { answer } = await callApi<{ answer: string }>(`/pros/${pro.id}/ask`, { question });
      setAnswers((current) => ({ ...current, [pro.id]: answer }));
    });

  const book = (pro: Pro) =>
    attempt(async () => {
      const { url } = await callApi<{ url: string }>("/payments/visits", {
        proId: pro.id,
        visitFee: pro.visitFeeCents / 100,
      });
      window.location.assign(url);
    });

  return (
    <section>
      <h2>Find a tradesperson</h2>
      <input value={city} onChange={(event) => setCity(event.target.value)} placeholder="Your city" />
      <button onClick={search}>Search</button>
      <ul>
        {pros.map((pro) => (
          <li key={pro.id}>
            <strong>{pro.displayName}</strong> {pro.trade} {pro.verified && "(licence checked)"}
            <p>{pro.bio}</p>
            <button onClick={() => ask(pro)}>Ask a question</button>
            {signedIn && <button onClick={() => book(pro)}>Book a visit for ${pro.visitFeeCents / 100}</button>}
            {answers[pro.id] && <p>{answers[pro.id]}</p>}
          </li>
        ))}
      </ul>
      {signedIn && (
        <label>
          Joining as a tradesperson? Add a photo of your ID
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void attempt(() => uploadIdPhoto(file));
            }}
          />
        </label>
      )}
    </section>
  );
}

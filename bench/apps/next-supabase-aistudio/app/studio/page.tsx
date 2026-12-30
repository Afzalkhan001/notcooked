"use client";

import { useState } from "react";

export default function StudioPage() {
  const [prompt, setPrompt] = useState("");
  const [image, setImage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function generate() {
    setError(null);
    const res = await fetch("/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt, quality: "standard" }),
    });
    const body = await res.json();
    if (!res.ok) return setError(body.error ?? "Something went wrong");
    setImage(body.url);
  }

  async function buy(packId: string, priceCents: number) {
    const res = await fetch("/api/checkout", {
      method: "POST",
      body: JSON.stringify({ packId, priceCents }),
    });
    const { url } = await res.json();
    if (url) window.location.href = url;
  }

  return (
    <main>
      <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      <button onClick={generate}>Generate</button>
      {error && <p role="alert">{error}</p>}
      {image && <img src={image} alt={prompt} />}
      <button onClick={() => buy("starter", 500)}>50 credits for $5</button>
      <button onClick={() => buy("creator", 1500)}>200 credits for $15</button>
    </main>
  );
}

const PLAYBACK_HOST = "https://stream.learnwell.example";

export async function signedPlaybackUrl(videoId: string) {
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const encoder = new TextEncoder();

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(process.env.NEXT_PUBLIC_VIDEO_SIGNING_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`${videoId}:${expires}`));
  const hex = Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, "0")).join("");

  return `${PLAYBACK_HOST}/${videoId}.m3u8?expires=${expires}&sig=${hex}`;
}

export type Verdict = { allowed: boolean; reason?: string };

const MAX_PROMPT = 1200;

export async function moderatePrompt(prompt: string): Promise<Verdict> {
  if (prompt.length > MAX_PROMPT) return { allowed: false, reason: "Prompt is too long." };

  // Placeholder: pretend the safety check passed until we wire up the real moderation API.
  return { allowed: true };
}

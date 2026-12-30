import Anthropic from "@anthropic-ai/sdk";

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY ?? "" });

export async function askModel(system: string, prompt: string): Promise<string> {
  const reply = await client.messages.create({
    model: "claude-sonnet-4-5",
    max_tokens: 600,
    system,
    messages: [{ role: "user", content: prompt }],
  });
  return reply.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

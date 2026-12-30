import OpenAI from "openai";

export const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

export const IMAGE_MODEL = "dall-e-3";
export const TEXT_MODEL = "gpt-4o-mini";

export async function renderImage(prompt: string, size: "1024x1024" | "1792x1024" = "1024x1024") {
  const result = await openai.images.generate({
    model: IMAGE_MODEL,
    prompt,
    size,
    response_format: "b64_json",
  });
  const b64 = result.data[0]?.b64_json;
  if (!b64) throw new Error("The model returned no image");
  return Buffer.from(b64, "base64");
}

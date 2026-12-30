import { z } from "zod";
import { config } from "../config.js";
import { HttpError } from "../errors.js";

const estimateSchema = z.object({
  lowUsd: z.number(),
  highUsd: z.number(),
  explanation: z.string(),
});

type Estimate = z.infer<typeof estimateSchema>;

/** Asks the model for a rough price range and checks the shape of what comes back. */
export async function roughEstimate(problem: string): Promise<Estimate> {
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.openAiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "gpt-4o",
      max_tokens: 300,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: "Estimate a home repair. Reply as JSON with lowUsd, highUsd and a one-sentence explanation.",
        },
        { role: "user", content: problem },
      ],
    }),
  });

  if (!response.ok) throw new HttpError(502, "We could not make an estimate right now");
  const body = await response.json();
  return estimateSchema.parse(JSON.parse(body.choices[0].message.content));
}

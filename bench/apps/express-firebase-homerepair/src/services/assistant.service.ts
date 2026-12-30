import type { Firestore } from "firebase-admin/firestore";
import type OpenAI from "openai";
import { HttpError } from "../errors.js";

const MODEL = "gpt-4o-mini";

export class AssistantService {
  constructor(
    private readonly openai: OpenAI,
    private readonly db: Firestore,
  ) {}

  /** Turns a few loose notes into a description a tradesperson can quote on. */
  async describeJob(notes: string): Promise<string> {
    return this.complete(
      "Rewrite the customer's notes as a clear repair job description of at most 120 words. Do not invent details.",
      notes,
    );
  }

  /** Translations cost one credit each. */
  async translate(uid: string, text: string, language: string): Promise<string> {
    await this.takeCredit(uid);
    return this.complete(`Translate the text into ${language}. Return only the translation.`, text);
  }

  async answerAboutPro(profile: { displayName: string; trade: string; bio: string }, question: string): Promise<string> {
    return this.complete(
      `Answer questions about this tradesperson, using only these facts: ${JSON.stringify(profile)}`,
      question,
    );
  }

  private async takeCredit(uid: string): Promise<void> {
    const ref = this.db.doc(`users/${uid}`);
    await this.db.runTransaction(async (tx) => {
      const credits: number = (await tx.get(ref)).get("aiCredits") ?? 0;
      if (credits < 1) throw new HttpError(402, "You have no AI credits left");
      tx.update(ref, { aiCredits: credits - 1 });
    });
  }

  private async complete(instructions: string, input: string): Promise<string> {
    const completion = await this.openai.chat.completions.create({
      model: MODEL,
      max_tokens: 400,
      messages: [
        { role: "system", content: instructions },
        { role: "user", content: input },
      ],
    });
    const text = completion.choices[0]?.message.content;
    if (!text) throw new HttpError(502, "The assistant did not answer, please try again");
    return text.trim();
  }
}

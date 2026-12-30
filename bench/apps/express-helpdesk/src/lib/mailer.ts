import { setTimeout as sleep } from "node:timers/promises";
import { config } from "../config.js";

interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

const MAX_ATTEMPTS = 3;

export async function sendMail(message: MailMessage): Promise<void> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const response = await fetch(config.mail.endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.mail.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(message),
    });
    if (response.ok) {
      return;
    }
    const jitter = Math.random() * 150;
    await sleep(2 ** attempt * 200 + jitter);
  }
  throw new Error(`Mail provider rejected message "${message.subject}"`);
}

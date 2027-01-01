import { createHmac, timingSafeEqual } from "node:crypto";
import { need } from "./aws";

interface CheckoutRequest {
  reference: string;
  amountCents: number;
  email: string;
  description: string;
}

/** Opens a payment page at Paylane and returns its address. */
export async function startCheckout(request: CheckoutRequest): Promise<string> {
  const response = await fetch(`${need("PAYMENTS_URL")}/checkouts`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${need("PAYMENTS_SECRET_KEY")}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      ...request,
      currency: "EUR",
      returnUrl: `${need("SITE_URL")}/account`,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`Paylane answered ${response.status}`);

  const { url } = (await response.json()) as { url: string };
  return url;
}

const TOLERANCE_SECONDS = 300;

/** The header looks like "t=1735689600,v1=<hex>" and signs "<t>.<body>". */
export function signatureMatches(body: string, header: string | undefined): boolean {
  const parts = new Map((header ?? "").split(",").map((part) => part.split("=", 2) as [string, string]));
  const sentAt = Number(parts.get("t"));
  const given = Buffer.from(parts.get("v1") ?? "", "hex");
  if (!Number.isFinite(sentAt) || Math.abs(Date.now() / 1000 - sentAt) > TOLERANCE_SECONDS) return false;

  const wanted = createHmac("sha256", need("PAYMENTS_WEBHOOK_SECRET")).update(`${sentAt}.${body}`).digest();
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

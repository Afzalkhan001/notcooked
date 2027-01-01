import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { z } from "zod";
import { HttpError, json, rawBody, route } from "../lib/http";
import { signatureMatches } from "../lib/payments";
import { markOrderPaid } from "../services/orders";
import { activateVoucher } from "../services/vouchers";

const noticeSchema = z.object({
  type: z.string(),
  reference: z.string().regex(/^(order|voucher):[A-Za-z0-9-]+$/),
  amountCents: z.number().int().nonnegative(),
  currency: z.literal("EUR"),
});

export const webhook = route(async (event: APIGatewayProxyEventV2) => {
  const body = rawBody(event);
  if (!signatureMatches(body, event.headers["x-paylane-signature"])) {
    throw new HttpError(401, "The signature is not right");
  }

  const notice = noticeSchema.parse(JSON.parse(body));
  if (notice.type !== "checkout.paid") return json({ received: true });

  const [kind, id] = notice.reference.split(":");
  if (kind === "order") await markOrderPaid(id, notice.amountCents);
  else await activateVoucher(id, notice.amountCents);
  return json({ received: true });
});

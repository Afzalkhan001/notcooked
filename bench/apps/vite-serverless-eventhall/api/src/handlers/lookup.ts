import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { z } from "zod";
import { json, readBody, route } from "../lib/http";
import { takeAttempt } from "../lib/rateLimit";
import { finishLookup, startLookup } from "../services/lookups";
import { ordersForEmail } from "../services/orders";

const startBody = z.object({ email: z.string().trim().toLowerCase().email().max(200) });

export const start = route(async (event: APIGatewayProxyEventV2) => {
  const { email } = readBody(event, startBody);
  await takeAttempt(`lookup-ip:${event.requestContext.http.sourceIp}`, 20, 3600);
  await takeAttempt(`lookup-mail:${email}`, 5, 3600);
  return json({ lookupId: await startLookup(email) });
});

const finishBody = z.object({
  lookupId: z.string().uuid(),
  code: z.string().regex(/^\d{6}$/),
});

export const finish = route(async (event: APIGatewayProxyEventV2) => {
  await takeAttempt(`lookup-try:${event.requestContext.http.sourceIp}`, 30, 3600);
  const { lookupId, code } = readBody(event, finishBody);
  const email = await finishLookup(lookupId, code);

  const orders = await ordersForEmail(email);
  return json({
    orders: orders
      .filter((order) => order.status === "paid")
      .map(({ orderId, eventTitle, startsAt, guestName, seats }) => ({
        orderId,
        eventTitle,
        startsAt,
        guestName,
        seats,
      })),
  });
});

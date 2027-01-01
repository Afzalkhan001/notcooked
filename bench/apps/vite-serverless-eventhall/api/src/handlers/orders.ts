import type { APIGatewayProxyEventV2WithJWTAuthorizer } from "aws-lambda";
import { z } from "zod";
import { requireUser } from "../lib/auth";
import { remember } from "../lib/cache";
import { HttpError, json, pathParam, readBody, route } from "../lib/http";
import { startCheckout } from "../lib/payments";
import { createOrder, keepHold, ordersForCustomer, ownOrder } from "../services/orders";

const orderBody = z.object({
  eventId: z.string().min(1).max(80),
  seats: z.number().int().min(1).max(8),
  guestName: z.string().trim().min(2).max(80),
});

export const create = route(async (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  const user = requireUser(event);
  const order = await createOrder(user, readBody(event, orderBody));
  return json({ order }, 201);
});

export const checkout = route(async (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  const user = requireUser(event);
  const order = await ownOrder(pathParam(event, "orderId"), user.id);
  if (order.status !== "pending" || order.dueCents <= 0) {
    throw new HttpError(409, "There is nothing to pay for this order");
  }

  await keepHold(order.orderId);
  const checkoutUrl = await startCheckout({
    reference: `order:${order.orderId}`,
    amountCents: order.dueCents,
    email: user.email,
    description: `${order.seats} x ${order.eventTitle}`,
  });
  return json({ checkoutUrl });
});

export const mine = route(async (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  const user = requireUser(event);
  const orders = await remember("orders:mine", 20, () => ordersForCustomer(user.id));
  return json({ orders });
});

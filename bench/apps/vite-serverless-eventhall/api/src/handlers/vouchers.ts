import type { APIGatewayProxyEventV2WithJWTAuthorizer } from "aws-lambda";
import { z } from "zod";
import { requireUser } from "../lib/auth";
import { json, pathParam, readBody, route } from "../lib/http";
import { startCheckout } from "../lib/payments";
import { takeAttempt } from "../lib/rateLimit";
import { adjustVoucher, createVoucher, listVouchers, redeemVoucher } from "../services/vouchers";

const buyBody = z.object({
  amountCents: z.number().int().min(1000).max(50000),
  recipientName: z.string().trim().min(1).max(80),
  recipientEmail: z.string().email().max(200),
  greeting: z.string().trim().max(500).default(""),
  imageUrl: z.string().url().max(500).optional(),
});

export const buy = route(async (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  const user = requireUser(event);
  const voucher = await createVoucher(user.id, readBody(event, buyBody));
  const checkoutUrl = await startCheckout({
    reference: `voucher:${voucher.voucherCode}`,
    amountCents: voucher.amountCents,
    email: user.email,
    description: "Marlowe Halls gift voucher",
  });
  return json({ checkoutUrl }, 201);
});

const redeemBody = z.object({
  orderId: z.string().uuid(),
  voucherCode: z.string().trim().toUpperCase().length(14),
});

export const redeem = route(async (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  const user = requireUser(event);
  await takeAttempt(`redeem:${user.id}`, 10, 600);
  const { orderId, voucherCode } = readBody(event, redeemBody);
  return json(await redeemVoucher(voucherCode, orderId, user.id));
});

export const adminList = route(async (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  requireUser(event);
  return json({ vouchers: await listVouchers() });
});

const adjustBody = z.object({
  deltaCents: z.number().int().min(-50000).max(50000),
  reason: z.string().trim().min(3).max(200),
});

export const adminAdjust = route(async (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  const user = requireUser(event);
  const { deltaCents, reason } = readBody(event, adjustBody);
  const voucher = await adjustVoucher(pathParam(event, "voucherCode"), deltaCents, reason, user.email);
  return json({ voucher });
});

import { randomBytes } from "node:crypto";
import type { HydratedDocument, InferSchemaType } from "mongoose";
import { Order } from "../models/order.js";
import { renderTicketQr } from "../utils/qr.js";

type OrderDoc = HydratedDocument<InferSchemaType<typeof Order.schema>>;

export async function issueTickets(order: OrderDoc) {
  const codes = Array.from({ length: order.quantity }, () =>
    randomBytes(9).toString("base64url"),
  );
  order.set({ status: "paid", tickets: codes.map((code) => ({ code })) });
  await order.save();
  return codes;
}

export async function redeemTicket(code: string) {
  const now = new Date();
  const updated = await Order.findOneAndUpdate(
    { status: "paid", tickets: { $elemMatch: { code, redeemedAt: null } } },
    { $set: { "tickets.$.redeemedAt": now } },
    { new: true },
  );
  return updated
    ? { ok: true, name: updated.name, redeemedAt: now }
    : { ok: false, reason: "Ticket is unknown or already used" };
}

export async function ticketAttachments(codes: string[]) {
  return Promise.all(
    codes.map(async (code, index) => ({
      filename: `ticket-${index + 1}.png`,
      content: await renderTicketQr(code),
    })),
  );
}

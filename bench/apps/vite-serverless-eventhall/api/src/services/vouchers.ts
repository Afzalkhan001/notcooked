import { randomInt } from "node:crypto";
import { GetCommand, PutCommand, ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { conditionFailed, db, queueMail, tables } from "../lib/aws";
import { HttpError } from "../lib/http";
import { applyVoucher, markOrderPaid, ownOrder } from "./orders";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export interface Voucher {
  voucherCode: string;
  buyerId: string;
  recipientEmail: string;
  recipientName: string;
  greeting: string;
  imageUrl?: string;
  amountCents: number;
  balanceCents: number;
  status: "unpaid" | "active" | "blocked";
  createdAt: string;
  validUntil: string;
}

type VoucherInput = Pick<
  Voucher,
  "recipientEmail" | "recipientName" | "greeting" | "imageUrl" | "amountCents"
>;

function newCode(): string {
  return Array.from({ length: 14 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
}

export async function createVoucher(buyerId: string, input: VoucherInput): Promise<Voucher> {
  const now = new Date();
  const validUntil = new Date(now);
  validUntil.setFullYear(now.getFullYear() + 2);

  const voucher: Voucher = {
    ...input,
    voucherCode: newCode(),
    buyerId,
    balanceCents: input.amountCents,
    status: "unpaid",
    createdAt: now.toISOString(),
    validUntil: validUntil.toISOString(),
  };
  await db.send(
    new PutCommand({
      TableName: tables.vouchers,
      Item: voucher,
      ConditionExpression: "attribute_not_exists(voucherCode)",
    }),
  );
  return voucher;
}

export async function findVoucher(voucherCode: string): Promise<Voucher | undefined> {
  const result = await db.send(new GetCommand({ TableName: tables.vouchers, Key: { voucherCode } }));
  return result.Item as Voucher | undefined;
}

export async function activateVoucher(voucherCode: string, paidCents: number): Promise<void> {
  try {
    await db.send(
      new UpdateCommand({
        TableName: tables.vouchers,
        Key: { voucherCode },
        UpdateExpression: "SET #status = :active",
        ConditionExpression: "#status = :unpaid AND amountCents <= :paid",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":active": "active", ":unpaid": "unpaid", ":paid": paidCents },
      }),
    );
  } catch (error) {
    if (!conditionFailed(error)) throw error;
    console.warn("Payment for a voucher that is not waiting for one", { paidCents });
    return;
  }
  await queueMail({ kind: "voucher", voucherCode });
}

export async function redeemVoucher(code: string, orderId: string, userId: string) {
  const order = await ownOrder(orderId, userId);
  if (order.status !== "pending" || order.voucherCode) {
    throw new HttpError(409, "You cannot use a voucher on this order any more");
  }

  const voucher = await findVoucher(code);
  if (!voucher || voucher.status !== "active" || voucher.validUntil < new Date().toISOString()) {
    throw new HttpError(404, "We do not know this voucher, or it has ended");
  }
  const usedCents = Math.min(voucher.balanceCents, order.dueCents);
  if (usedCents <= 0) throw new HttpError(409, "There is no money left on this voucher");

  await db.send(
    new UpdateCommand({
      TableName: tables.vouchers,
      Key: { voucherCode: voucher.voucherCode },
      UpdateExpression: "SET balanceCents = :left, lastUsedAt = :now",
      ExpressionAttributeValues: {
        ":left": voucher.balanceCents - usedCents,
        ":now": new Date().toISOString(),
      },
    }),
  );

  const dueCents = await applyVoucher(orderId, voucher.voucherCode, usedCents);
  if (dueCents === 0) await markOrderPaid(orderId, 0);
  return { usedCents, dueCents, leftOnVoucher: voucher.balanceCents - usedCents };
}

export async function listVouchers(): Promise<Voucher[]> {
  const result = await db.send(new ScanCommand({ TableName: tables.vouchers, Limit: 250 }));
  const vouchers = (result.Items ?? []) as Voucher[];
  return vouchers.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function adjustVoucher(voucherCode: string, deltaCents: number, reason: string, by: string) {
  try {
    const result = await db.send(
      new UpdateCommand({
        TableName: tables.vouchers,
        Key: { voucherCode },
        UpdateExpression: "SET balanceCents = balanceCents + :delta, lastChange = :change",
        ConditionExpression: "attribute_exists(voucherCode) AND balanceCents >= :floor",
        ExpressionAttributeValues: {
          ":delta": deltaCents,
          ":floor": Math.max(0, -deltaCents),
          ":change": { reason, by, at: new Date().toISOString() },
        },
        ReturnValues: "ALL_NEW",
      }),
    );
    return result.Attributes as Voucher;
  } catch (error) {
    if (conditionFailed(error)) throw new HttpError(409, "This change is not possible for this voucher");
    throw error;
  }
}

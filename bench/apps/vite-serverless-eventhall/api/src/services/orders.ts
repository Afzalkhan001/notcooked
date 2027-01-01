import { randomUUID } from "node:crypto";
import {
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type TransactWriteCommandInput,
} from "@aws-sdk/lib-dynamodb";
import { conditionFailed, db, queueMail, tables } from "../lib/aws";
import type { User } from "../lib/auth";
import { HttpError } from "../lib/http";
import { findEvent } from "./events";

const HOLD_SECONDS = 20 * 60;

interface Order {
  orderId: string;
  customerId: string;
  email: string;
  guestName: string;
  surnameKey?: string;
  eventId: string;
  eventTitle: string;
  startsAt: string;
  seats: number;
  totalCents: number;
  dueCents: number;
  voucherCode?: string;
  voucherCents?: number;
  status: "pending" | "paid" | "expired";
  holdUntil: number;
  createdAt: string;
}

interface OrderInput {
  eventId: string;
  seats: number;
  guestName: string;
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

export async function createOrder(user: User, input: OrderInput): Promise<Order> {
  const event = await findEvent(input.eventId);
  if (!event || event.status === "cancelled") throw new HttpError(404, "There are no tickets on sale for this event");

  const totalCents = event.priceCents * input.seats;
  const order: Order = {
    orderId: randomUUID(),
    customerId: user.id,
    email: user.email,
    guestName: input.guestName,
    eventId: event.eventId,
    eventTitle: event.title,
    startsAt: event.startsAt,
    seats: input.seats,
    totalCents,
    dueCents: totalCents,
    status: "pending",
    holdUntil: nowSeconds() + HOLD_SECONDS,
    createdAt: new Date().toISOString(),
  };

  try {
    await db.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: tables.events,
              Key: { eventId: event.eventId },
              UpdateExpression: "SET seatsLeft = seatsLeft - :seats",
              ConditionExpression: "seatsLeft >= :seats",
              ExpressionAttributeValues: { ":seats": input.seats },
            },
          },
          { Put: { TableName: tables.orders, Item: order } },
        ],
      }),
    );
  } catch (error) {
    if (conditionFailed(error)) throw new HttpError(409, "There are not enough seats left");
    throw error;
  }
  return order;
}

export async function findOrder(orderId: string): Promise<Order | undefined> {
  const result = await db.send(new GetCommand({ TableName: tables.orders, Key: { orderId } }));
  return result.Item as Order | undefined;
}

export async function ownOrder(orderId: string, userId: string): Promise<Order> {
  const order = await findOrder(orderId);
  if (!order || order.customerId !== userId) throw new HttpError(404, "We cannot find this order");
  return order;
}

async function ordersBy(index: string, field: string, value: string): Promise<Order[]> {
  const result = await db.send(
    new QueryCommand({
      TableName: tables.orders,
      IndexName: index,
      KeyConditionExpression: "#field = :value",
      ExpressionAttributeNames: { "#field": field },
      ExpressionAttributeValues: { ":value": value },
      ScanIndexForward: false,
    }),
  );
  return (result.Items ?? []) as Order[];
}

export const ordersForCustomer = (customerId: string) => ordersBy("byCustomer", "customerId", customerId);

export const ordersForEmail = (email: string) => ordersBy("byEmail", "email", email);

export async function guestsForEvent(eventId: string) {
  const orders = await ordersBy("byEvent", "eventId", eventId);
  return orders
    .filter((order) => order.status === "paid")
    .sort((a, b) => (a.surnameKey ?? "").localeCompare(b.surnameKey ?? ""))
    .map(({ orderId, guestName, email, seats }) => ({ orderId, guestName, email, seats }));
}

export async function keepHold(orderId: string): Promise<void> {
  await db.send(
    new UpdateCommand({
      TableName: tables.orders,
      Key: { orderId },
      UpdateExpression: "SET holdUntil = :until",
      ConditionExpression: "#status = :pending",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":until": nowSeconds() + HOLD_SECONDS, ":pending": "pending" },
    }),
  );
}

export async function applyVoucher(orderId: string, voucherCode: string, usedCents: number): Promise<number> {
  const result = await db.send(
    new UpdateCommand({
      TableName: tables.orders,
      Key: { orderId },
      UpdateExpression: "SET dueCents = dueCents - :used, voucherCode = :code, voucherCents = :used",
      ConditionExpression: "#status = :pending AND attribute_not_exists(voucherCode) AND dueCents >= :used",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":used": usedCents, ":code": voucherCode, ":pending": "pending" },
      ReturnValues: "ALL_NEW",
    }),
  );
  return (result.Attributes as Order).dueCents;
}

export async function markOrderPaid(orderId: string, paidCents: number): Promise<void> {
  let order: Order;
  try {
    const result = await db.send(
      new UpdateCommand({
        TableName: tables.orders,
        Key: { orderId },
        UpdateExpression: "SET #status = :paid, paidCents = :cents, paidAt = :now",
        ConditionExpression: "#status = :pending AND dueCents <= :cents",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":paid": "paid",
          ":pending": "pending",
          ":cents": paidCents,
          ":now": new Date().toISOString(),
        },
        ReturnValues: "ALL_NEW",
      }),
    );
    order = result.Attributes as Order;
  } catch (error) {
    if (!conditionFailed(error)) throw error;
    console.warn("Payment for an order that is not waiting for one", { orderId, paidCents });
    return;
  }

  await db.send(
    new UpdateCommand({
      TableName: tables.loyalty,
      Key: { customerId: order.customerId },
      UpdateExpression: "ADD points :points",
      ExpressionAttributeValues: { ":points": Math.floor(order.totalCents / 100) },
    }),
  );
  await queueMail({ kind: "tickets", orderId });
}

export async function staleOrders(): Promise<Order[]> {
  const result = await db.send(
    new QueryCommand({
      TableName: tables.orders,
      IndexName: "byStatus",
      KeyConditionExpression: "#status = :pending AND holdUntil < :now",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":pending": "pending", ":now": nowSeconds() },
      Limit: 100,
    }),
  );
  return (result.Items ?? []) as Order[];
}

/** Gives the seats back, and the voucher money too when a voucher was used. */
export async function releaseOrder(order: Order): Promise<void> {
  const items: TransactWriteCommandInput["TransactItems"] = [
    {
      Update: {
        TableName: tables.orders,
        Key: { orderId: order.orderId },
        UpdateExpression: "SET #status = :expired",
        ConditionExpression: "#status = :pending AND holdUntil < :now AND dueCents = :due",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":expired": "expired",
          ":pending": "pending",
          ":now": nowSeconds(),
          ":due": order.dueCents,
        },
      },
    },
    {
      Update: {
        TableName: tables.events,
        Key: { eventId: order.eventId },
        UpdateExpression: "SET seatsLeft = seatsLeft + :seats",
        ExpressionAttributeValues: { ":seats": order.seats },
      },
    },
  ];
  if (order.voucherCode) {
    items.push({
      Update: {
        TableName: tables.vouchers,
        Key: { voucherCode: order.voucherCode },
        UpdateExpression: "SET balanceCents = balanceCents + :back",
        ExpressionAttributeValues: { ":back": order.voucherCents ?? 0 },
      },
    });
  }

  try {
    await db.send(new TransactWriteCommand({ TransactItems: items }));
  } catch (error) {
    if (!conditionFailed(error)) throw error;
  }
}

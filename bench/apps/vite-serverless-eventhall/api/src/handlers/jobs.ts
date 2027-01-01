import { CloudWatchClient, PutMetricDataCommand } from "@aws-sdk/client-cloudwatch";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { DynamoDBStreamEvent } from "aws-lambda";
import { buckets, db, s3, tables } from "../lib/aws";
import { listBetween } from "../services/events";
import { guestsForEvent, releaseOrder, staleOrders } from "../services/orders";

const cloudwatch = new CloudWatchClient({});

/** Runs every five minutes. */
export const expireHolds = async (): Promise<void> => {
  const orders = await staleOrders();
  for (const order of orders) {
    await releaseOrder(order);
  }
  console.info("Released old holds", { count: orders.length });
};

/** Runs for every new order and adds the key that the guest list is sorted by. */
export const orderCreated = async (event: DynamoDBStreamEvent): Promise<void> => {
  for (const record of event.Records) {
    const image = record.dynamodb?.NewImage;
    const orderId = image?.orderId?.S;
    const guestName = image?.guestName?.S;
    if (!orderId || !guestName) continue;

    const words = guestName.toLowerCase().split(/\s+/);
    await db.send(
      new UpdateCommand({
        TableName: tables.orders,
        Key: { orderId },
        UpdateExpression: "SET surnameKey = :key",
        ExpressionAttributeValues: { ":key": [words.at(-1), ...words.slice(0, -1)].join(" ") },
      }),
    );
  }
};

function csvCell(value: string | number): string {
  const text = String(value);
  const plain = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${plain.replace(/"/g, '""')}"`;
}

/** Runs every evening and writes the guest lists for the next day. */
export const nightlyExport = async (): Promise<void> => {
  const day = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const events = await listBetween(`${day}T00:00:00.000Z`, `${day}T23:59:59.999Z`);

  let seats = 0;
  for (const hallEvent of events) {
    const guests = await guestsForEvent(hallEvent.eventId);
    seats += guests.reduce((sum, guest) => sum + guest.seats, 0);
    const rows = guests.map((guest) => [guest.guestName, guest.email, guest.seats, guest.orderId]);
    await s3.send(
      new PutObjectCommand({
        Bucket: buckets.exports,
        Key: `guests/${day}/${hallEvent.eventId}.csv`,
        Body: [["Name", "E-mail", "Seats", "Order"], ...rows].map((row) => row.map(csvCell).join(",")).join("\n"),
        ContentType: "text/csv; charset=utf-8",
      }),
    );
  }

  await cloudwatch.send(
    new PutMetricDataCommand({
      Namespace: "MarloweHalls",
      MetricData: [{ MetricName: "GuestsTomorrow", Value: seats, Unit: "Count" }],
    }),
  );
};

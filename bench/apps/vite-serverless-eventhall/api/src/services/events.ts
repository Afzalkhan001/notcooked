import { randomUUID } from "node:crypto";
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { conditionFailed, db, tables } from "../lib/aws";
import { HttpError } from "../lib/http";

type EventStatus = "on-sale" | "delayed" | "cancelled";

interface HallEvent {
  eventId: string;
  listing: "public";
  hall: string;
  title: string;
  descriptionHtml: string;
  startsAt: string;
  priceCents: number;
  seatsLeft: number;
  status: EventStatus;
  statusNote?: string;
  posterFolder?: string;
}

type NewEvent = Pick<HallEvent, "hall" | "title" | "descriptionHtml" | "startsAt" | "priceCents"> & {
  seats: number;
};

export async function findEvent(eventId: string): Promise<HallEvent | undefined> {
  const result = await db.send(new GetCommand({ TableName: tables.events, Key: { eventId } }));
  return result.Item as HallEvent | undefined;
}

export async function listBetween(from: string, to: string): Promise<HallEvent[]> {
  const result = await db.send(
    new QueryCommand({
      TableName: tables.events,
      IndexName: "byListing",
      KeyConditionExpression: "listing = :listing AND startsAt BETWEEN :from AND :to",
      ExpressionAttributeValues: { ":listing": "public", ":from": from, ":to": to },
      Limit: 200,
    }),
  );
  return (result.Items ?? []) as HallEvent[];
}

export async function createEvent(input: NewEvent): Promise<HallEvent> {
  const { seats, ...details } = input;
  const event: HallEvent = {
    ...details,
    eventId: `evt_${randomUUID()}`,
    listing: "public",
    seatsLeft: seats,
    status: "on-sale",
  };
  await db.send(new PutCommand({ TableName: tables.events, Item: event }));
  return event;
}

type EventChanges = Partial<
  Pick<HallEvent, "title" | "descriptionHtml" | "startsAt" | "priceCents" | "status" | "statusNote" | "posterFolder">
>;

export async function changeEvent(eventId: string, changes: EventChanges): Promise<void> {
  const fields = Object.entries(changes).filter(([, value]) => value !== undefined);
  if (fields.length === 0) return;

  try {
    await db.send(
      new UpdateCommand({
        TableName: tables.events,
        Key: { eventId },
        UpdateExpression: `SET ${fields.map((_, index) => `#f${index} = :v${index}`).join(", ")}`,
        ConditionExpression: "attribute_exists(eventId)",
        ExpressionAttributeNames: Object.fromEntries(fields.map(([name], index) => [`#f${index}`, name])),
        ExpressionAttributeValues: Object.fromEntries(fields.map(([, value], index) => [`:v${index}`, value])),
      }),
    );
  } catch (error) {
    if (conditionFailed(error)) throw new HttpError(404, "We do not know this event");
    throw error;
  }
}

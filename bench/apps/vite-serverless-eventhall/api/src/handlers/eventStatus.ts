import type { LambdaFunctionURLEvent } from "aws-lambda";
import { z } from "zod";
import { json, readBody, route } from "../lib/http";
import { changeEvent } from "../services/events";

const statusBody = z.object({
  eventId: z.string().min(1).max(80),
  status: z.enum(["on-sale", "delayed", "cancelled"]),
  note: z.string().trim().max(200).default(""),
});

export const handler = route(async (event: LambdaFunctionURLEvent) => {
  const { eventId, status, note } = readBody(event, statusBody);
  await changeEvent(eventId, { status, statusNote: note });
  console.info("Event status changed", { eventId, status });
  return json({ eventId, status });
});

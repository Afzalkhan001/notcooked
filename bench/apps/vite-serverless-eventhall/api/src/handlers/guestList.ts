import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { HttpError, json, pathParam, route } from "../lib/http";
import { findEvent } from "../services/events";
import { guestsForEvent } from "../services/orders";

export const handler = route(async (event: APIGatewayProxyEventV2) => {
  const eventId = pathParam(event, "eventId");
  const hallEvent = await findEvent(eventId);
  if (!hallEvent) throw new HttpError(404, "We do not know this event");

  const guests = await guestsForEvent(eventId);
  const seats = guests.reduce((sum, guest) => sum + guest.seats, 0);
  return json({ title: hallEvent.title, startsAt: hallEvent.startsAt, seats, guests });
});

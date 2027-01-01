import { randomUUID } from "node:crypto";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { APIGatewayProxyEventV2, APIGatewayProxyEventV2WithJWTAuthorizer } from "aws-lambda";
import { z } from "zod";
import { buckets, db, s3, tables } from "../lib/aws";
import { requireStaff, requireUser } from "../lib/auth";
import { remember } from "../lib/cache";
import { HttpError, json, pathParam, readBody, route } from "../lib/http";
import { changeEvent, createEvent, findEvent, listBetween } from "../services/events";
import { ordersForCustomer } from "../services/orders";

const DAY_MS = 24 * 60 * 60 * 1000;

export const list = route(async (_event: APIGatewayProxyEventV2) => {
  const events = await remember("events:upcoming", 60, () =>
    listBetween(new Date().toISOString(), new Date(Date.now() + 365 * DAY_MS).toISOString()),
  );
  return json({ events });
});

export const get = route(async (event: APIGatewayProxyEventV2) => {
  const found = await findEvent(pathParam(event, "eventId"));
  if (!found) throw new HttpError(404, "We do not know this event");
  return json({ event: found });
});

export const reviews = route(async (event: APIGatewayProxyEventV2) => {
  const result = await db.send(
    new QueryCommand({
      TableName: tables.reviews,
      KeyConditionExpression: "eventId = :eventId",
      ExpressionAttributeValues: { ":eventId": pathParam(event, "eventId") },
      ProjectionExpression: "reviewId, displayName, stars, reviewText, createdAt",
      Limit: 50,
    }),
  );
  return json({ reviews: result.Items ?? [] });
});

const reviewBody = z.object({
  displayName: z.string().trim().min(1).max(40),
  stars: z.number().int().min(1).max(5),
  reviewText: z.string().trim().min(3).max(2000),
});

export const addReview = route(async (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  const user = requireUser(event);
  const eventId = pathParam(event, "eventId");
  const input = readBody(event, reviewBody);

  const orders = await ordersForCustomer(user.id);
  if (!orders.some((order) => order.eventId === eventId && order.status === "paid")) {
    throw new HttpError(403, "Only guests of this event can write a review");
  }

  const review = {
    ...input,
    eventId,
    reviewId: randomUUID(),
    customerId: user.id,
    createdAt: new Date().toISOString(),
  };
  await db.send(new PutCommand({ TableName: tables.reviews, Item: review }));
  return json({ reviewId: review.reviewId }, 201);
});

const eventBody = z.object({
  hall: z.enum(["Great Hall", "Garden Hall", "Cellar"]),
  title: z.string().trim().min(3).max(120),
  descriptionHtml: z.string().max(20000),
  startsAt: z.string().datetime(),
  priceCents: z.number().int().min(100).max(100000),
  seats: z.number().int().min(1).max(2500),
});

export const create = route(async (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  requireStaff(event);
  const created = await createEvent(readBody(event, eventBody));
  return json({ event: created }, 201);
});

const changesBody = eventBody.pick({ title: true, descriptionHtml: true, startsAt: true, priceCents: true }).partial();

export const change = route(async (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  requireStaff(event);
  await changeEvent(pathParam(event, "eventId"), readBody(event, changesBody));
  return json({ changed: true });
});

export const posterUpload = route(async (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  requireStaff(event);
  const found = await findEvent(pathParam(event, "eventId"));
  if (!found) throw new HttpError(404, "We do not know this event");

  const upload = new PutObjectCommand({
    Bucket: buckets.posters,
    Key: `posters/${found.eventId}/original-${randomUUID()}.jpg`,
    ContentType: "image/jpeg",
  });
  return json({ uploadUrl: await getSignedUrl(s3, upload, { expiresIn: 300 }) });
});

import { randomUUID } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from "aws-lambda";
import { z } from "zod";
import { buckets, s3 } from "../lib/aws";
import { requireUser } from "../lib/auth";
import { remember } from "../lib/cache";
import { HttpError, json, readBody, route } from "../lib/http";

const Bucket = buckets.documents;
const folderOf = (userId: string) => `hire/${userId}/`;

const TYPES: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
};

function keyFromQuery(event: APIGatewayProxyEventV2WithJWTAuthorizer): string {
  const key = event.queryStringParameters?.key;
  if (!key) throw new HttpError(400, "Please choose a document");
  return key;
}

const uploadBody = z.object({
  title: z.string().trim().min(1).max(60),
  contentType: z.enum(["application/pdf", "image/jpeg", "image/png"]),
});

export const upload = route(async (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  const user = requireUser(event);
  const { title, contentType } = readBody(event, uploadBody);
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const key = `${folderOf(user.id)}${randomUUID()}-${slug}.${TYPES[contentType]}`;
  const command = new PutObjectCommand({ Bucket, Key: key, ContentType: contentType });
  return json({ key, uploadUrl: await getSignedUrl(s3, command, { expiresIn: 300 }) }, 201);
});

export const list = route(async (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  const user = requireUser(event);
  const documents = await remember(`documents:${user.id}`, 5, async () => {
    const result = await s3.send(new ListObjectsV2Command({ Bucket, Prefix: folderOf(user.id), MaxKeys: 100 }));
    return (result.Contents ?? []).map((item) => ({
      key: item.Key,
      size: item.Size,
      uploadedAt: item.LastModified?.toISOString(),
    }));
  });
  return json({ documents });
});

export const link = route(async (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  requireUser(event);
  const key = keyFromQuery(event);
  const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket, Key: key }), { expiresIn: 300 });
  return json({ url });
});

export const remove = route(async (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  const user = requireUser(event);
  const key = keyFromQuery(event);
  if (!key.startsWith(folderOf(user.id))) throw new HttpError(404, "We cannot find this document");
  await s3.send(new DeleteObjectCommand({ Bucket, Key: key }));
  return json({ removed: true });
});

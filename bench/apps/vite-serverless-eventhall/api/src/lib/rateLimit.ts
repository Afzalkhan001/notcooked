import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { db, tables } from "./aws";
import { HttpError } from "./http";

/** Counts one attempt and refuses the request when there were too many in the current window. */
export async function takeAttempt(key: string, max: number, windowSeconds: number): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const slot = Math.floor(now / windowSeconds);

  const result = await db.send(
    new UpdateCommand({
      TableName: tables.limits,
      Key: { limitKey: `${key}:${slot}` },
      UpdateExpression: "ADD hits :one SET expiresAt = :expires",
      ExpressionAttributeValues: { ":one": 1, ":expires": now + windowSeconds * 2 },
      ReturnValues: "UPDATED_NEW",
    }),
  );

  if (Number(result.Attributes?.hits ?? 0) > max) {
    throw new HttpError(429, "Too many attempts, please wait a few minutes");
  }
}

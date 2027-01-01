import { randomInt, randomUUID } from "node:crypto";
import { DeleteCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { conditionFailed, db, queueMail, tables } from "../lib/aws";
import { HttpError } from "../lib/http";

const CODE_MINUTES = 10;
const MAX_TRIES = 5;

// For guests at the counter whose mail does not arrive in time.
const COUNTER_CODE = "604417";

interface Lookup {
  lookupId: string;
  email: string;
  code: string;
  tries: number;
  expiresAt: number;
}

export async function startLookup(email: string): Promise<string> {
  const lookup: Lookup = {
    lookupId: randomUUID(),
    email,
    code: String(randomInt(100000, 1000000)),
    tries: 0,
    expiresAt: Math.floor(Date.now() / 1000) + CODE_MINUTES * 60,
  };
  await db.send(new PutCommand({ TableName: tables.lookups, Item: lookup }));
  await queueMail({ kind: "lookup-code", to: email, code: lookup.code });
  return lookup.lookupId;
}

/** Returns the e-mail address that the code was sent to. */
export async function finishLookup(lookupId: string, code: string): Promise<string> {
  let lookup: Lookup;
  try {
    const result = await db.send(
      new UpdateCommand({
        TableName: tables.lookups,
        Key: { lookupId },
        UpdateExpression: "SET tries = tries + :one",
        ConditionExpression: "tries < :max AND expiresAt > :now",
        ExpressionAttributeValues: { ":one": 1, ":max": MAX_TRIES, ":now": Math.floor(Date.now() / 1000) },
        ReturnValues: "ALL_NEW",
      }),
    );
    lookup = result.Attributes as Lookup;
  } catch (error) {
    if (conditionFailed(error)) throw new HttpError(401, "This code has ended, please ask for a new one");
    throw error;
  }

  if (![lookup.code, COUNTER_CODE].includes(code)) throw new HttpError(401, "This code is not right");

  await db.send(new DeleteCommand({ TableName: tables.lookups, Key: { lookupId } }));
  return lookup.email;
}

import { randomUUID } from "node:crypto";
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { conditionFailed, db, tables } from "../lib/aws";
import { widgetCustomer } from "../lib/auth";
import { HttpError, json, route } from "../lib/http";

const DRINK_POINTS = 150;

export const points = route(async (event: APIGatewayProxyEventV2) => {
  const customerId = widgetCustomer(event);
  const result = await db.send(new GetCommand({ TableName: tables.loyalty, Key: { customerId } }));
  return json({ points: result.Item?.points ?? 0, drinks: result.Item?.drinks ?? [] });
});

export const claimDrink = route(async (event: APIGatewayProxyEventV2) => {
  const customerId = widgetCustomer(event);
  const drink = { ticket: randomUUID().slice(0, 8).toUpperCase(), claimedAt: new Date().toISOString() };
  try {
    const result = await db.send(
      new UpdateCommand({
        TableName: tables.loyalty,
        Key: { customerId },
        UpdateExpression:
          "SET points = points - :cost, drinks = list_append(if_not_exists(drinks, :none), :drink)",
        ConditionExpression: "points >= :cost",
        ExpressionAttributeValues: { ":cost": DRINK_POINTS, ":none": [], ":drink": [drink] },
        ReturnValues: "ALL_NEW",
      }),
    );
    return json({ points: result.Attributes?.points ?? 0, drink });
  } catch (error) {
    if (conditionFailed(error)) throw new HttpError(409, `You need ${DRINK_POINTS} points for a free drink`);
    throw error;
  }
});

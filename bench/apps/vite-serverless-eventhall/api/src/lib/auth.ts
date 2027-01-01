import type { APIGatewayProxyEventV2, APIGatewayProxyEventV2WithJWTAuthorizer } from "aws-lambda";
import { HttpError } from "./http";

export interface User {
  id: string;
  email: string;
  groups: string[];
}

// API Gateway hands the group list over as text, for example "[staff managers]".
function readGroups(claim: unknown): string[] {
  if (Array.isArray(claim)) return claim.map(String);
  return String(claim ?? "")
    .replace(/[[\]]/g, "")
    .split(/[\s,]+/)
    .filter(Boolean);
}

export function requireUser(event: APIGatewayProxyEventV2WithJWTAuthorizer): User {
  const claims = event.requestContext.authorizer?.jwt?.claims;
  if (!claims?.sub) throw new HttpError(401, "Please sign in");
  return {
    id: String(claims.sub),
    email: String(claims.email ?? "").toLowerCase(),
    groups: readGroups(claims["cognito:groups"]),
  };
}

export function requireStaff(event: APIGatewayProxyEventV2WithJWTAuthorizer): User {
  const user = requireUser(event);
  if (!user.groups.includes("staff")) throw new HttpError(403, "This page is for staff");
  return user;
}

// The points widget also runs on the pages of the two hall restaurants.
export function widgetCustomer(event: APIGatewayProxyEventV2): string {
  const customerId = event.headers["x-customer-id"];
  if (!customerId) throw new HttpError(401, "Please sign in to see your points");
  return customerId;
}

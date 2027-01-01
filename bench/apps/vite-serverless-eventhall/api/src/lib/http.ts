import type { APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { ZodError, type z, type ZodTypeAny } from "zod";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function json(body: unknown, statusCode = 200): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
    body: JSON.stringify(body),
  };
}

export function route<E>(run: (event: E) => Promise<APIGatewayProxyStructuredResultV2>) {
  return async (event: E): Promise<APIGatewayProxyStructuredResultV2> => {
    try {
      return await run(event);
    } catch (error) {
      if (error instanceof HttpError) return json({ message: error.message }, error.status);
      if (error instanceof ZodError) {
        const fields = error.issues.map((issue) => issue.path.join("."));
        return json({ message: "Please check what you filled in", fields }, 400);
      }
      console.error(error);
      return json({ message: "Something went wrong, please try again" }, 500);
    }
  };
}

interface BodyCarrier {
  body?: string;
  isBase64Encoded: boolean;
}

export function rawBody(event: BodyCarrier): string {
  if (!event.body) return "";
  return event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body;
}

export function readBody<S extends ZodTypeAny>(event: BodyCarrier, schema: S): z.infer<S> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody(event) || "{}");
  } catch {
    throw new HttpError(400, "The request is not valid JSON");
  }
  return schema.parse(parsed);
}

export function pathParam(event: { pathParameters?: Record<string, string | undefined> }, name: string): string {
  const value = event.pathParameters?.[name];
  if (!value) throw new HttpError(400, `${name} is missing`);
  return value;
}

// Small helpers for route handlers.
import type * as z from 'zod';
import { appUrl, clientIp, projectFromToken, withinRate } from './auth';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Reads the body as text, stopping at `maxBytes` whatever Content-Length says. */
export async function readBody(req: Request, maxBytes: number): Promise<string> {
  if (Number(req.headers.get('content-length') ?? 0) > maxBytes) throw new HttpError(413, 'The request is too large.');
  if (!req.body) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of req.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new HttpError(413, 'The request is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function readJson<T extends z.ZodType>(req: Request, schema: T, maxBytes = 64 * 1024): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readBody(req, maxBytes));
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'The body is not valid JSON.');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new HttpError(400, `${issue.path.join('.') || 'body'}: ${issue.message}`);
  }
  return parsed.data;
}

/** Runs a handler for the holder of a project token. */
export async function withProject(req: Request, fn: (projectId: string) => Promise<Response>): Promise<Response> {
  try {
    if (!(await withinRate(`api-ip:${clientIp(req)}`, 600, 60))) throw new HttpError(429, 'Too many requests. Try again in a minute.');
    const caller = await projectFromToken(req);
    if (!caller) throw new HttpError(401, 'The project token is missing, wrong or revoked.');
    if (!(await withinRate(`api:${caller.tokenId}`, 240, 60))) throw new HttpError(429, 'Too many requests. Try again in a minute.');
    return await fn(caller.projectId);
  } catch (err) {
    if (err instanceof HttpError) return Response.json({ error: err.message }, { status: err.status });
    console.error(err);
    return Response.json({ error: 'Something went wrong on the server.' }, { status: 500 });
  }
}

/** For plain form posts: the browser says which site the form was on. */
export const sameOrigin = (req: Request) => req.headers.get('origin') === appUrl();

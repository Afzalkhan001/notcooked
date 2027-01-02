import 'server-only';
import { env } from './env';

function withParams(base: string, path: string, params: Record<string, string>) {
  const url = new URL(path, base);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url.toString();
}

export function visitorLink(request: Request, path: string, params: Record<string, string>) {
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  return withParams(`https://${host}`, path, params);
}

export function siteLink(path: string, params: Record<string, string> = {}) {
  return withParams(env.SITE_URL, path, params);
}

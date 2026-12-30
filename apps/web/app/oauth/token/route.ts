import { clientIp, withinRate } from '@/lib/auth';
import { HttpError, readBody } from '@/lib/http';
import { exchange, oauthError, OAuthFailure, oauthJson, preflight } from '@/lib/oauth';

// notcooked-ignore auth-missing: this is where a one-time code or refresh token is checked and exchanged
export async function POST(req: Request) {
  try {
    if (!(await withinRate(`token:${clientIp(req)}`, 120, 60))) return oauthJson({ error: 'temporarily_unavailable' }, 429);
    let body: string;
    try {
      body = await readBody(req, 16 * 1024);
    } catch (err) {
      throw new OAuthFailure('invalid_request', err instanceof HttpError ? err.message : 'Could not read the body.');
    }
    return oauthJson(await exchange(Object.fromEntries(new URLSearchParams(body))));
  } catch (err) {
    return oauthError(err);
  }
}
export const OPTIONS = preflight;

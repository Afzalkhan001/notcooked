// Dynamic client registration (RFC 7591). Open by design: registering grants nothing until a person approves.
import { clientIp, withinRate } from '@/lib/auth';
import { HttpError, readBody } from '@/lib/http';
import { oauthError, OAuthFailure, oauthJson, preflight, registerClient } from '@/lib/oauth';

// notcooked-ignore auth-missing: MCP clients register themselves before anyone signs in; it is rate limited and grants no access
export async function POST(req: Request) {
  try {
    if (!(await withinRate(`register:${clientIp(req)}`, 20, 3600))) return oauthJson({ error: 'temporarily_unavailable', error_description: 'Too many registrations. Try again later.' }, 429);
    let input: unknown;
    try {
      input = JSON.parse(await readBody(req, 16 * 1024));
    } catch (err) {
      throw new OAuthFailure('invalid_client_metadata', err instanceof HttpError ? err.message : 'The body is not valid JSON.');
    }
    const client = await registerClient(input && typeof input === 'object' ? input : {});
    return oauthJson({ ...client, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }, 201);
  } catch (err) {
    return oauthError(err);
  }
}
export const OPTIONS = preflight;

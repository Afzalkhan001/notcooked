import { clientIp, withinRate } from '@/lib/auth';
import { readBody } from '@/lib/http';
import { oauthError, oauthJson, preflight, revoke } from '@/lib/oauth';

// notcooked-ignore auth-missing: holding the token is the permission to revoke it (RFC 7009)
export async function POST(req: Request) {
  try {
    if (!(await withinRate(`token:${clientIp(req)}`, 120, 60))) return oauthJson({ error: 'temporarily_unavailable' }, 429);
    const token = new URLSearchParams(await readBody(req, 16 * 1024)).get('token');
    if (token) await revoke(token);
    return oauthJson({});
  } catch (err) {
    return oauthError(err);
  }
}
export const OPTIONS = preflight;

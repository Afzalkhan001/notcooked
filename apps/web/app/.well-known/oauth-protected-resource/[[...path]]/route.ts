// RFC 9728: tells an MCP client which server signs people in. Served at both addresses clients try.
import { appUrl } from '@/lib/auth';
import { mcpUrl, OPEN_CORS, preflight, SCOPE } from '@/lib/oauth';

export const dynamic = 'force-dynamic';
export async function GET(_req: Request, { params }: { params: Promise<{ path?: string[] }> }) {
  const path = (await params).path?.join('/');
  if (path && path !== 'api/mcp') return new Response('Not found', { status: 404 });
  return Response.json({ resource: mcpUrl(), authorization_servers: [appUrl()], scopes_supported: [SCOPE], bearer_methods_supported: ['header'], resource_name: 'NotCooked' }, { headers: OPEN_CORS });
}
export const OPTIONS = preflight;

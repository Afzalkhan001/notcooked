// The remote MCP server: lets a chat assistant answer "is my project safe to launch?" from uploaded findings.
import { createMcpHandler, getOAuthProtectedResourceMetadataUrl, requireBearerAuth } from '@modelcontextprotocol/server';
import { withinRate } from '@/lib/auth';
import { buildServer } from '@/lib/mcp';
import { mcpUrl, OPEN_CORS, preflight, SCOPE, verifyAccessToken } from '@/lib/oauth';

const handler = createMcpHandler(({ authInfo }) => {
  const userId = authInfo?.extra?.userId;
  if (typeof userId !== 'string') throw new Error('No user on this request.');
  return buildServer(userId);
});

function open(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(OPEN_CORS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

async function serve(req: Request): Promise<Response> {
  const gate = requireBearerAuth({
    verifier: { verifyAccessToken },
    requiredScopes: [SCOPE],
    expectedResource: new URL(mcpUrl()),
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(new URL(mcpUrl())),
  });
  const auth = await gate(req);
  if (auth instanceof Response) return open(auth);
  if (!(await withinRate(`mcp:${String(auth.extra?.userId)}`, 240, 60))) return open(new Response('Too many requests', { status: 429 }));
  return open(await handler.fetch(req, { authInfo: auth }));
}

export { serve as GET, serve as POST, serve as DELETE, preflight as OPTIONS };

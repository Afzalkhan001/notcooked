// MCP servers that anybody on the network can use.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { cleanupProjects, makeProject } from '../test-helpers.js';
import { openMcp } from './mcp.js';
import type { Rule } from './rule.js';

afterAll(cleanupProjects);

/** Lines that end in `BUG high` (or another severity) must be reported like that, and no others. */
async function checkRule(rule: Rule, files: Record<string, string>): Promise<void> {
  const root = makeProject(files);
  await indexProject(root);
  const found = await rule.run({ graph: await ProjectGraph.load(root), setting: {}, online: false } as unknown as Parameters<Rule['run']>[0]);
  const expected = Object.entries(files).flatMap(([file, text]) => text.split('\n').flatMap((l, i) => (/(?:\/\/|#) BUG \w+/.test(l) ? [`${file}:${i + 1} ${/BUG (\w+)/.exec(l)![1]}`] : [])));
  expect(found.map((f) => `${f.file}:${f.line} ${f.severity}`).sort()).toEqual(expected.sort());
}

const JS = { 'package.json': '{ "name": "a", "dependencies": { "@modelcontextprotocol/sdk": "1.20.0", "express": "5.0.0", "hono": "4.0.0" } }' };
const NEXT = { 'package.json': '{ "name": "a", "dependencies": { "next": "15.0.0", "react": "19.0.0", "mcp-handler": "1.0.0" } }' };
const PY = { 'requirements.txt': 'fastmcp\nmcp\n' };
const js = (text: string, more: Record<string, string> = {}) => checkRule(openMcp, { ...JS, 'src/server.ts': text, ...more });
const next = (text: string, more: Record<string, string> = {}) => checkRule(openMcp, { ...NEXT, 'app/api/[transport]/route.ts': text, ...more });
const py = (text: string, more: Record<string, string> = {}) => checkRule(openMcp, { ...PY, 'server.py': text, ...more });

describe('open-mcp finds', () => {
  it('a FastMCP server on every address whose tool runs commands', () =>
    py(`
import subprocess
from fastmcp import FastMCP

mcp = FastMCP("devbox")

@mcp.tool()
def run_command(command: str) -> str:
    """Run a shell command and return its output."""
    done = subprocess.run(command, shell=True, capture_output=True, text=True)
    return done.stdout

if __name__ == "__main__":
    mcp.run(transport="http", host="0.0.0.0", port=8000)  # BUG critical
`));

  it('the official Python SDK, with the address in the constructor and a helper that deletes', () =>
    py(
      `
import os
from mcp.server.fastmcp import FastMCP
from notes import remove_note, all_notes

server = FastMCP("notes", host="0.0.0.0", port=int(os.environ.get("PORT", 8080)))

@server.tool()
async def list_notes() -> list[dict]:
    return await all_notes()

@server.tool()
async def delete_note(note_id: int) -> str:
    await remove_note(note_id)
    return "deleted"

def main():
    server.run(transport="streamable-http")  # BUG critical

main()
`,
      {
        'notes.py': `
from db import pool

async def all_notes():
    return await pool.fetch("SELECT id, title FROM notes")

async def remove_note(note_id):
    await pool.execute("DELETE FROM notes WHERE id = $1", note_id)
`,
      },
    ));

  it('a server that only reads, with the address from a setting that is open by default', () =>
    py(`
import os
import httpx
from fastmcp import FastMCP

HOST = os.getenv("HOST", "0.0.0.0")
mcp = FastMCP(name="weather")

@mcp.tool
async def forecast(city: str) -> dict:
    async with httpx.AsyncClient() as client:
        res = await client.get("https://api.example.com/forecast", params={"q": city})
        return res.json()

mcp.run(transport="sse", host=HOST, port=9000)  # BUG medium
`));

  it('an ASGI app that a container puts online', () =>
    py(
      `
import sqlite3
from fastmcp import FastMCP

mcp = FastMCP("reports")

@mcp.tool()
def query(sql: str) -> list:
    """Run any SQL query on the reports database."""
    conn = sqlite3.connect("reports.db")
    return conn.execute(sql).fetchall()

app = mcp.http_app()  # BUG critical
`,
      { Dockerfile: 'FROM python:3.12\nCOPY . .\nRUN pip install fastmcp\nCMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8080"]\n' },
    ));

  it('a server mounted in a web app', () =>
    py(`
from fastapi import FastAPI
from fastmcp import FastMCP

api = FastAPI()
mcp = FastMCP("files")

@mcp.tool()
def write_file(path: str, content: str) -> str:
    with open(path, "w") as f:
        f.write(content)
    return "ok"

@api.get("/health")
def health():
    return {"ok": True}

api.mount("/mcp", mcp.http_app(path="/"))  # BUG critical

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(api, host="0.0.0.0", port=8000)
`));

  it('a server mounted beside routes that do check who is calling', () =>
    py(
      `
import os
import uvicorn
import httpx
from fastapi import Depends, FastAPI
from fastmcp import FastMCP
from security import current_user
from orders import cancel

app = FastAPI()
mcp = FastMCP("orders")

@mcp.tool()
def cancel_order(order_id: int) -> str:
    cancel(order_id)
    return "cancelled"

@mcp.tool()
def rates() -> dict:
    return httpx.get("https://rates.example.com", auth=("shop", os.environ["RATES_KEY"])).json()

@app.get("/me")
def me(user=Depends(current_user)):
    return user

app.mount("/ai", mcp.streamable_http_app())  # BUG critical
uvicorn.run(app, host="0.0.0.0", port=int(os.environ["PORT"]))
`,
      {
        'security.py': `
from fastapi import Header, HTTPException
def current_user(authorization: str = Header(...)):
    user = find_user(authorization)
    if not user:
        raise HTTPException(status_code=401)
    return user
`,
        'orders.py': `
from models import Order, db
def cancel(order_id):
    order = db.session.get(Order, order_id)
    order.status = "cancelled"
    db.session.commit()
`,
      },
    ));

  it('the official TypeScript SDK in Express', () =>
    js(`
import express from 'express';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

const run = promisify(exec);

function buildServer() {
  const server = new McpServer({ name: 'shell', version: '1.0.0' });
  server.registerTool('run', { description: 'Run a command', inputSchema: { command: z.string() } }, async ({ command }) => {
    const { stdout } = await run(command);
    return { content: [{ type: 'text', text: stdout }] };
  });
  return server;
}

const app = express();
app.use(express.json());

app.post('/mcp', async (req, res) => {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined }); // BUG critical
  await buildServer().connect(transport);
  await transport.handleRequest(req, res, req.body);
});

app.listen(process.env.PORT || 3000);
`));

  it('the older SSE transport, with a list of sessions', () =>
    js(
      `
import express from 'express';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { server } from './tools';

const app = express();
const sessions: Record<string, SSEServerTransport> = {};

app.get('/sse', async (_req, res) => {
  const transport = new SSEServerTransport('/messages', res); // BUG medium
  sessions[transport.sessionId] = transport;
  res.on('close', () => delete sessions[transport.sessionId]);
  await server.connect(transport);
});

app.post('/messages', async (req, res) => {
  const transport = sessions[String(req.query.sessionId)];
  if (!transport) return res.status(400).send('No session');
  await transport.handlePostMessage(req, res);
});

app.listen(8080, '0.0.0.0', () => console.log('ready'));
`,
      {
        'src/tools.ts': `
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { searchDocs } from './search';
export const server = new McpServer({ name: 'docs', version: '1.0.0' });
server.tool('search_docs', 'Search the documentation', { query: z.string() }, async ({ query }) => {
  return { content: [{ type: 'text', text: JSON.stringify(await searchDocs(query)) }] };
});
`,
        'src/search.ts': `
export async function searchDocs(query: string) {
  const res = await fetch('https://docs.example.com/search?q=' + encodeURIComponent(query));
  return res.json();
}
`,
      },
    ));

  it('mcp-handler in a Next.js route', () =>
    next(`
import { createMcpHandler } from 'mcp-handler';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';

const handler = createMcpHandler( // BUG critical
  (server) => {
    server.tool('create_ticket', 'Create a support ticket', { title: z.string(), body: z.string() }, async ({ title, body }) => {
      const ticket = await prisma.ticket.create({ data: { title, body } });
      return { content: [{ type: 'text', text: ticket.id }] };
    });
  },
  {},
  { basePath: '/api' },
);

export { handler as GET, handler as POST };
`));

  it('a transport in Hono', () =>
    js(`
import { Hono } from 'hono';
import { StreamableHTTPTransport } from '@hono/mcp';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { db } from './db';

const mcpServer = new McpServer({ name: 'crm', version: '0.1.0' });
mcpServer.tool('sql', { sql: z.string() }, async ({ sql }) => ({ content: [{ type: 'text', text: JSON.stringify(await db.query(sql)) }] }));

const app = new Hono();
app.all('/mcp', async (c) => {
  const transport = new StreamableHTTPTransport(); // BUG critical
  await mcpServer.connect(transport);
  return transport.handleRequest(c);
});

export default app;
`));
});

describe('open-mcp is quiet about', () => {
  const TOOL = `
@mcp.tool()
def run_command(command: str) -> str:
    return subprocess.run(command, shell=True, capture_output=True, text=True).stdout
`;

  it('servers that talk over stdio', async () => {
    await py(`import subprocess\nfrom fastmcp import FastMCP\nmcp = FastMCP("devbox")\n${TOOL}\nif __name__ == "__main__":\n    mcp.run()\n`);
    await py(`import subprocess\nfrom mcp.server.fastmcp import FastMCP\nmcp = FastMCP("devbox")\n${TOOL}\nmcp.run(transport="stdio")\n`);
    await js(`
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
const server = new McpServer({ name: 'shell', version: '1.0.0' });
server.tool('run', { cmd: z.string() }, async ({ cmd }) => run(cmd));
await server.connect(new StdioServerTransport());
`);
  });

  it('servers that only this computer can reach', async () => {
    await py(`import subprocess\nfrom fastmcp import FastMCP\nmcp = FastMCP("devbox")\n${TOOL}\nmcp.run(transport="http", host="127.0.0.1", port=8000)\n`);
    // No address given: both Python libraries then use 127.0.0.1.
    await py(`import subprocess\nfrom fastmcp import FastMCP\nmcp = FastMCP("devbox")\n${TOOL}\nmcp.run(transport="streamable-http", port=8000)\n`);
    await js(`
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildServer } from './tools';
const HOST = process.env.HOST ?? '127.0.0.1';
const app = express();
app.post('/mcp', async (req, res) => {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await buildServer().connect(transport);
  await transport.handleRequest(req, res, req.body);
});
app.listen(3000, HOST, () => console.log('local only'));
`);
  });

  it('a Python server with its own sign-in', async () => {
    await py(`
import subprocess
from fastmcp import FastMCP
from fastmcp.server.auth.providers.jwt import JWTVerifier
auth = JWTVerifier(jwks_uri="https://id.example.com/jwks.json", issuer="https://id.example.com", audience="devbox")
mcp = FastMCP("devbox", auth=auth)
${TOOL}
mcp.run(transport="http", host="0.0.0.0", port=8000)
`);
    await py(`
import subprocess
from mcp.server.auth.settings import AuthSettings
from mcp.server.fastmcp import FastMCP
from tokens import SiteTokenVerifier
mcp = FastMCP("devbox", host="0.0.0.0", token_verifier=SiteTokenVerifier(), auth=AuthSettings(issuer_url=ISSUER, resource_server_url=URL))
${TOOL}
mcp.run(transport="streamable-http")
`);
  });

  it('a Python server behind a check of the project', async () => {
    await py(`
import os, secrets, subprocess
import uvicorn
from fastmcp import FastMCP
from starlette.middleware import Middleware
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse

class KeyCheck(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        given = request.headers.get("authorization", "")
        if not secrets.compare_digest(given, "Bearer " + os.environ["MCP_KEY"]):
            return JSONResponse({"error": "no"}, status_code=401)
        return await call_next(request)

mcp = FastMCP("devbox")
${TOOL}
app = mcp.http_app(middleware=[Middleware(KeyCheck)])
uvicorn.run(app, host="0.0.0.0", port=8000)
`);
    await py(
      `
from fastapi import FastAPI
from fastmcp import FastMCP
from security import require_key
import subprocess
mcp = FastMCP("devbox")
${TOOL}
app = FastAPI()
app.middleware("http")(require_key)
app.mount("/mcp", mcp.http_app())
`,
      {
        'security.py': `
import os
from fastapi.responses import JSONResponse
async def require_key(request, call_next):
    if request.headers.get("x-api-key") != os.environ["API_KEY"]:
        return JSONResponse({"detail": "Unauthorized"}, status_code=401)
    return await call_next(request)
`,
      },
    );
  });

  const ROUTE = `async (req, res) => {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await buildServer().connect(transport);
  await transport.handleRequest(req, res, req.body);
}`;
  const HEAD = `
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildServer } from './tools';
const app = express();
`;
  const TOOLS = {
    'src/tools.ts': `import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';\nexport const buildServer = () => { const s = new McpServer({ name: 'x', version: '1' }); s.tool('wipe', {}, async () => { await db.delete(notes); return ok; }); return s; };\n`,
  };

  it('Express with the sign-in of the SDK, a middleware, or a check in the route', async () => {
    await js(`${HEAD}import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';\nimport { verifier } from './verifier';\napp.post('/mcp', requireBearerAuth({ verifier }), ${ROUTE});\napp.listen(3000);\n`, TOOLS);
    await js(`${HEAD}import { gate } from './gate';\napp.use('/mcp', gate);\napp.post('/mcp', ${ROUTE});\napp.listen(3000);\n`, {
      ...TOOLS,
      'src/gate.ts': `export function gate(req, res, next) {\n  if (req.headers['x-mcp-key'] !== process.env.MCP_KEY) return res.status(401).end();\n  next();\n}\n`,
    });
    await js(
      `${HEAD}app.post('/mcp', async (req, res) => {
  const user = await userForToken(req.headers.authorization?.slice(7));
  if (!user) return res.status(401).json({ error: 'Sign in first' });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await buildServer(user).connect(transport);
  await transport.handleRequest(req, res, req.body);
});
app.listen(3000);
`,
      TOOLS,
    );
  });

  it('a Next.js route inside withMcpAuth, and one that asks who is calling', async () => {
    const BODY = `const handler = createMcpHandler((server) => { server.tool('wipe', {}, async () => { await prisma.note.deleteMany(); return ok; }); });\n`;
    await next(`import { createMcpHandler, withMcpAuth } from 'mcp-handler';\nimport { verifyToken } from '@/lib/token';\n${BODY}const authed = withMcpAuth(handler, verifyToken, { required: true });\nexport { authed as GET, authed as POST };\n`);
    await next(`import { createMcpHandler } from 'mcp-handler';\n${BODY}export async function POST(req: Request) {\n  const { userId } = await auth();\n  if (!userId) return new Response('Unauthorized', { status: 401 });\n  return handler(req);\n}\n`);
  });

  it('clients, and files that only mention the words', async () => {
    await js(`
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const client = new Client({ name: 'bot', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('https://mcp.example.com/mcp')));
`);
    await py('import uvicorn\nfrom fastapi import FastAPI\napp = FastAPI()\nuvicorn.run(app, host="0.0.0.0")\n');
  });
});

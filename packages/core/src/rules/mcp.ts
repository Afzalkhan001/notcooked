// MCP servers that answer over the network without asking who is calling. An MCP server hands its tools to whoever
// connects, so one that can run commands or change data is an open door to the computer it runs on.
import { insideParens, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { isPractice } from '../infra.js';
import type { Finding } from '../types.js';
import { checkRoutes, findNextMiddleware, JS_AUTH_SIGNAL, middlewareCovers } from './auth.js';
import { callsTo, eachUnit, type Call } from './calls.js';
import { refusesStrangers, provesSender } from './gates.js';
import { changesData } from './handlerdata.js';
import { around } from './near.js';
import { reaches } from './reach.js';
import { finding, type Rule } from './rule.js';
import { callersOf } from './stored.js';
import { flowOf, type Flow, type Unit } from './taint.js';

const IS_MCP = /modelcontextprotocol|@hono\/mcp|mcp-handler|mcp-adapter|agents\/mcp|\bFastMCP\b|\bMCPServer\b/;

// ---------------------------------------------------------------------------
// What the tools can do
// ---------------------------------------------------------------------------

const TOOL = /\.\s*(?:tool|registerTool|addTool)\s*(?:<[^()]*?>)?\(|\.\s*setRequestHandler\s*\(\s*(?=CallTool)/g;
const PY_TOOL = /^[ \t]*@[\w.]+\.(?:tool|call_tool)\b/m;
const RUNS = /\bsubprocess\s*\.|\bos\s*\.\s*(?:system|popen|exec\w*)\s*\(|\bcreate_subprocess_\w+\(|(?<![\w$.])(?:exec|eval|execSync|execFile\w*|spawn|spawnSync|execa\w*)\s*\(|\bnew\s+Function\s*\(|\bvm\s*\.\s*run\w*\(|\bDeno\.Command\b/;
/** `conn.execute(sql)`: the whole query comes from whoever calls the tool. */
const ANY_SQL = /\.\s*(?:execute|query|queryRawUnsafe|\$queryRawUnsafe|\$executeRawUnsafe|raw|unsafe|prepare|fetch\w*|read_sql\w*)\s*\(\s*(?:text\(\s*)?(?:sql|statement|stmt|sql_?query)\b|\b(?:db|conn\w*|cur|cursor|pool|session|engine|prisma)\s*\.\s*\$?(?:execute|query|queryRawUnsafe|executeRawUnsafe)\s*\(\s*(?:text\(\s*)?query\b/i;
const FILES = /\bopen\s*\([^()\n]*,\s*(?:mode\s*=\s*)?['"][wax]|\.(?:write_text|write_bytes|unlink|rmdir)\s*\(|\bshutil\.(?:rmtree|move|copy\w*)\(|\bos\.(?:remove|unlink|rename|rmdir)\(|\b(?:writeFile|appendFile|unlink|rm|rename)(?:Sync)?\s*\(/;

const isDangerous = { js: (t: string) => RUNS.test(t) || ANY_SQL.test(t) || FILES.test(t) || changesData(t, false), py: (t: string) => RUNS.test(t) || ANY_SQL.test(t) || FILES.test(t) || changesData(t, true) };

/** Can one of the tools run commands, code or SQL, or change something? */
function canDoHarm(graph: ProjectGraph, flow: Flow, files: string[]): boolean {
  for (const u of flow.units) {
    if (!files.includes(u.file)) continue;
    const tools = u.lang === 'py' ? (PY_TOOL.test(u.text) ? [u.text] : []) : [...callsTo(flow, u, TOOL)].map((c) => c.args);
    // `const run = promisify(exec)` at the top of the file hides the command from the tool that uses it.
    if (tools.length && /promisify\(\s*(?:\w+\.)?exec/.test(flow.text(u.file))) return true;
    if (tools.some((t) => isDangerous[u.lang](t) || reaches(graph, u.file, t, isDangerous[u.lang], 3))) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Who can reach it
// ---------------------------------------------------------------------------

const LOOPBACK = /\b127\.0\.0\.1\b|\blocalhost\b|::1/;
const EVERYWHERE = /\b0\.0\.0\.0\b|['"]::['"]/;
const DEPLOYS = /(^|\/)(?:Dockerfile[\w.-]*|[\w.-]*\.Dockerfile|Procfile|fly\.toml|render\.ya?ml|railway\.(?:json|toml)|app\.yaml|nixpacks\.toml|(?:docker-)?compose[\w.-]*\.ya?ml|[\w.-]+\.sh)$/i;

/** An address, with the names in it replaced by what they were set to: `HOST = os.getenv("HOST", "0.0.0.0")`. */
function addressOf(flow: Flow, u: Unit, expr: string): string {
  const names = [...expr.matchAll(/(?<![\w$.'"])[A-Za-z_$][\w$]*/g)].map((m) => m[0]);
  return [expr, ...names.flatMap((n) => [...flow.assignsOf(u).filter((a) => a.names.includes(n)).map((a) => a.rhs), flow.constant(u.file, n) ?? ''])].join(' ');
}

const keyword = (args: string, name: string): string | undefined => splitArgs(args).map((a) => new RegExp(`^\\s*${name}\\s*=(?!=)\\s*([\\s\\S]+)$`).exec(a)?.[1]?.trim()).find(Boolean);

/** Every port that the compose file publishes is for this computer only. */
function onlyPublishedHere(graph: ProjectGraph): boolean {
  const ports = [...graph.files.keys()].filter((f) => /(^|\/)(?:docker-)?compose[\w.-]*\.ya?ml$/i.test(f)).flatMap((f) => [...graph.read(f).matchAll(/^\s*-\s*["']?((?:[\d.]+:)?\d+:\d+)/gm)].map((m) => m[1]!));
  return ports.length > 0 && ports.every((p) => p.startsWith('127.0.0.1:'));
}

const putOnline = (graph: ProjectGraph): boolean => [...graph.files.keys()].some((f) => DEPLOYS.test(f) && !isPractice(f) && /--host[= "',]+(?:0\.0\.0\.0|::)|--bind[= "',]+0\.0\.0\.0|\b(?:FASTMCP_|UVICORN_)?HOST\s*[=:]\s*["']?0\.0\.0\.0/.test(graph.read(f)));

// ---------------------------------------------------------------------------
// Python
// ---------------------------------------------------------------------------

const PY_SINK = /(?<![\w.])(\w+)\s*\.\s*(run(?:_async)?|run_(?:http|streamable_http|sse)_async|http_app|streamable_http_app|sse_app)\s*\(/g;
const GIVEN_SIGN_IN = /\b(?:auth|token_verifier|auth_server_provider)\s*=\s*(?!None\b)\S/;
const PY_SIGN_IN = /\bget_access_token\(|FASTMCP_SERVER_AUTH|\b\w*(?:Auth|Bearer|ApiKey|Token)\w*Middleware\b/;

/**
 * Does something stop strangers before they get to a tool? A middleware does, and a check in the tool itself. The
 * `Depends(current_user)` of other routes does not: a mounted server never runs it.
 */
const pythonAsks = (flow: Flow, files: string[]): boolean =>
  files.some((f) => PY_SIGN_IN.test(flow.text(f))) ||
  flow.units.some((u) => files.includes(u.file) && (/\bcall_next\b|def\s+(?:dispatch|__call__)\b/.test(u.text) || PY_TOOL.test(u.text)) && (refusesStrangers(u.text) || provesSender(u.text) || /\bget_http_(?:headers|request)\(/.test(u.text)));

interface Sink extends Pick<Call, 'line'> {
  u: Unit;
}

function* pythonServers(graph: ProjectGraph, flow: Flow, u: Unit): Generator<Sink> {
  const file = flow.text(u.file);
  for (const c of callsTo(flow, u, PY_SINK)) {
    const [, name, method] = /^(\w+)\s*\.\s*(\w+)/.exec(c.name)!;
    const made = new RegExp(`(?<![\\w.])${name}\\s*(?::[^=\\n]+)?=\\s*(?:\\w+\\.)*(?:FastMCP|MCPServer)\\s*(?:\\.\\s*\\w+\\s*)?\\(`);
    const near = around(graph, u.file).filter((f) => f.endsWith('.py'));
    const maker = near.map((f) => ({ f, m: made.exec(flow.text(f)) })).find((x) => x.m);
    if (!maker?.m) continue;
    const ownArgs = insideParens(flow.text(maker.f), maker.m.index + maker.m[0].length - 1);
    if (/^run/.test(method!)) {
      if (!/http|sse/i.test(method === 'run' || method === 'run_async' ? addressOf(flow, u, keyword(c.args, 'transport') ?? (/^\s*["']/.test(c.args) ? splitArgs(c.args)[0]! : '')) : method!)) continue;
      const host = keyword(c.args, 'host') ?? keyword(ownArgs, 'host') ?? new RegExp(`\\b${name}\\.settings\\.host\\s*=\\s*([^\\n]+)`).exec(file)?.[1];
      // Without an address, FastMCP and the current official SDK listen on 127.0.0.1. The official SDK used 0.0.0.0 in
      // its first versions, which the code does not show.
      if (!(host ? EVERYWHERE.test(addressOf(flow, u, host)) : putOnline(graph))) continue;
    } else {
      // An app for uvicorn, which listens on this computer only, unless it is told otherwise.
      const started = near.some((f) => [...flow.text(f).matchAll(/\b(?:uvicorn|hypercorn)\s*\.\s*(?:run|Config)\s*\(/g)].some((m) => EVERYWHERE.test(addressOf(flow, flow.units.find((x) => x.file === f)!, keyword(insideParens(flow.text(f), m.index + m[0].length - 1), 'host') ?? ''))));
      if (!started && !putOnline(graph)) continue;
    }
    if (GIVEN_SIGN_IN.test(`${ownArgs} ${c.args}`) || new RegExp(`\\b${name}\\.auth\\s*=\\s*(?!None\\b)`).test(near.map((f) => flow.text(f)).join('\n')) || pythonAsks(flow, near)) continue;
    yield { u, line: c.line };
  }
}

// ---------------------------------------------------------------------------
// JavaScript
// ---------------------------------------------------------------------------

const JS_SINK = /\bnew\s+\w*(?:StreamableHTTP(?:Server)?|SSEServer|SSE)Transport\s*(?:<[^()]*?>)?\(|(?<![\w$.])createMcp(?:Route)?Handler\s*\(|(?<![\w$.])[A-Z][\w$]*\s*\.\s*(?:serve|serveSSE|mount)\s*\(\s*(?=['"`]\/)/g;
/** The sign-in parts of the SDK, of mcp-handler, Hono and Cloudflare. */
const JS_SIGN_IN = /\brequireBearerAuth\b|\bbearerAuth\s*\(|\bbasicAuth\s*\(|\bwithMcpAuth\b|\bexperimental_withMcpAuth\b|\bmcpAuth\w*|\bOAuthProvider\b|\bauthInfo\b|\bverifyAccessToken\b/;
/** A key that the server itself sends to another service. */
const SENT_ALONG = /['"]?\bauthorization['"]?\s*:/gi;
const signsIn = (text: string) => {
  const own = text.replace(SENT_ALONG, '_:');
  return JS_SIGN_IN.test(own) || JS_AUTH_SIGNAL.test(own) || refusesStrangers(own) || provesSender(own);
};

/** Every `listen` names this computer, or the app only answers to that name. */
function listensHere(flow: Flow, files: string[]): boolean {
  const addresses: string[] = [];
  for (const u of flow.units) {
    if (!files.includes(u.file)) continue;
    for (const c of callsTo(flow, u, /\.\s*listen\s*\(|(?<![\w$.])serve\s*\(/g)) addresses.push(splitArgs(c.args).filter((a) => !/=>|\bfunction\b/.test(a)).map((a) => addressOf(flow, u, a)).join(' '));
    // createMcpExpressApp() refuses every other name, unless it gets a host.
    for (const c of callsTo(flow, u, /\bcreateMcp(?:Express|Hono)App\s*\(/g)) if (!/\bhost\s*:|allowedHosts/.test(c.args)) return true;
  }
  return addresses.length > 0 && addresses.every((a) => LOOPBACK.test(a) && !EVERYWHERE.test(a));
}

function* jsServers(graph: ProjectGraph, flow: Flow, u: Unit): Generator<Sink> {
  const text = flow.text(u.file);
  for (const c of callsTo(flow, u, JS_SINK)) {
    const agent = /^([A-Z][\w$]*)\s*\.\s*\w+$/.exec(c.name)?.[1];
    if (/Client/.test(c.name) || (agent && !new RegExp(`\\bclass\\s+${agent}\\b[^{]*\\bextends\\s+McpAgent\\b`).test(text))) continue;
    if (JS_SIGN_IN.test(text) || listensHere(flow, around(graph, u.file))) continue;
    // The routes that make the connection, themselves or through this function.
    const users = [u, ...callersOf(flow, u).map((x) => x.unit)];
    const routes = checkRoutes(graph).filter((r) => users.some((x) => x.file === r.file && x.route && r.route.line === x.route.line));
    if (routes.length ? routes.every((r) => r.isProtected || r.devOnly || r.mountGuards.some(signsIn)) : signsIn(text)) continue;
    if (!routes.length && graph.isNext) {
      const path = u.file.replace(/^(?:.*\/)?app\//, '/').replace(/\/route\.\w+$/, '').replace(/^\/?/, '/');
      if (middlewareCovers(findNextMiddleware(graph), u.file, path)) continue;
    }
    yield { u, line: c.line };
  }
}

export const openMcp: Rule = {
  id: 'open-mcp',
  family: 'security',
  severity: 'critical',
  title: 'MCP server that anyone can use',
  description: 'An MCP server that answers over the network gives all its tools to whoever connects. Without a sign-in, a stranger can run them, and some tools run commands or change data.',
  run({ graph }) {
    const out: Finding[] = [];
    if (onlyPublishedHere(graph)) return out;
    eachUnit(graph, IS_MCP, true, (flow, u) => {
      if (isPractice(u.file) || out.some((o) => o.file === u.file)) return;
      for (const s of (u.lang === 'py' ? pythonServers : jsServers)(graph, flow, u)) {
        const harm = canDoHarm(graph, flow, around(graph, u.file));
        out.push(
          finding(
            this,
            u.file,
            s.line,
            harm
              ? 'This MCP server answers over the network and never asks who is calling. Its tools can run commands or change data, so anyone who finds the address can do that on your server.'
              : 'This MCP server answers over the network and never asks who is calling, so anyone who finds the address can use its tools, and whatever they cost or read.',
            u.lang === 'py'
              ? 'Give the server a sign-in: `FastMCP("name", auth=…)`. If only programs on this computer use it, start it with `mcp.run()` (stdio) or `host="127.0.0.1"`.'
              : 'Check a token before the MCP route: `app.post("/mcp", requireBearerAuth({ verifier }), …)` in Express, `withMcpAuth(handler, verifyToken, { required: true })` in Next.js. If only programs on this computer use it, use `StdioServerTransport` or listen on `127.0.0.1`.',
            harm ? 'critical' : 'medium',
          ),
        );
        break;
      }
    }, true);
    return out;
  },
};

// What runs in Kubernetes and in compose files, and which compose files run on a server.
import path from 'node:path';
import type { ProjectGraph } from '../graph.js';
import { get, items, type Node, readYaml, str } from '../parse/config.js';
import { runs } from './commands.js';

// ---------------------------------------------------------------------------
// Kubernetes
// ---------------------------------------------------------------------------

export interface Manifest {
  kind: string;
  name: string;
  namespace: string;
  file: string;
  line: number;
  body: Node;
}

const manifestCache = new WeakMap<ProjectGraph, Manifest[]>();

export function manifests(graph: ProjectGraph): Manifest[] {
  const done = manifestCache.get(graph);
  if (done) return done;
  const out: Manifest[] = [];
  manifestCache.set(graph, out);
  for (const file of graph.files.keys()) {
    if (!/\.ya?ml$/.test(file)) continue;
    const text = graph.read(file);
    if (!/^[ \t]*(?:- )?["']?apiVersion["']?\s*:/m.test(text) || !/^[ \t]*(?:- )?["']?kind["']?\s*:/m.test(text)) continue;
    for (const doc of readYaml(text)) {
      for (const body of str(doc, 'kind') === 'List' ? items(doc, 'items') : [doc]) {
        const kind = str(body, 'kind');
        if (kind) out.push({ kind, name: str(body, 'metadata.name'), namespace: str(body, 'metadata.namespace'), file, line: body.line, body });
      }
    }
  }
  return out;
}

/** The description of the pod that a workload starts. */
export const podOf = (m: Manifest): Node | undefined => (m.kind === 'Pod' ? get(m.body, 'spec') : (get(m.body, 'spec.template.spec') ?? get(m.body, 'spec.jobTemplate.spec.template.spec')));

// ---------------------------------------------------------------------------
// Compose files
// ---------------------------------------------------------------------------

export interface Port {
  /** The address it listens on. Empty means every address. */
  address: string;
  /** Empty when Docker picks one. */
  host: string;
  container: number;
  line: number;
}

export interface Service {
  name: string;
  file: string;
  line: number;
  body: Node;
  /** In lower case, without registry and tag: `postgres`, `bitnami/redis`. */
  image: string;
  ports: Port[];
  env: Map<string, { value: string; line: number }>;
}

/** An address that only this computer can reach. */
export const isLoopback = (address: string): boolean => /^(?:127\.\d+\.\d+\.\d+|\[?::1\]?|localhost)$|:-(?:127\.0\.0\.1|localhost)\}/.test(address);

const serviceCache = new WeakMap<ProjectGraph, Service[]>();

export function services(graph: ProjectGraph): Service[] {
  const done = serviceCache.get(graph);
  if (done) return done;
  const out: Service[] = [];
  serviceCache.set(graph, out);
  for (const file of graph.files.keys()) {
    if (!/\.ya?ml$/.test(file) || /(^|\/)\.github\//.test(file)) continue;
    if (!/(^|[/.-])compose[\w.-]*\.ya?ml$/.test(file) && !/^services:/m.test(graph.read(file))) continue;
    for (const doc of readYaml(graph.read(file))) {
      for (const [name, body] of get(doc, 'services')?.map ?? []) {
        if (!get(body, 'image') && !get(body, 'build')) continue;
        const env = new Map<string, { value: string; line: number }>();
        const vars = get(body, 'environment');
        for (const [k, v] of vars?.map ?? []) env.set(k, { value: v.text ?? '', line: v.line });
        for (const v of vars?.list ?? []) {
          const m = /^([^=]+)=?([\s\S]*)$/.exec(v.text ?? '');
          if (m) env.set(m[1]!, { value: m[2]!, line: v.line });
        }
        out.push({ name, file, line: body.line, body, image: str(body, 'image').toLowerCase().replace(/@.*$/, '').replace(/:[^/:]*$/, '').replace(/^[\w-]+\.[\w.-]+(?::\d+)?\//, '').replace(/^library\//, ''), ports: items(body, 'ports').flatMap(portOf), env });
      }
    }
  }
  return out;
}

const PROXY = /(?:^|\/)(?:caddy|nginx|traefik|cloudflared|haproxy|nginx-proxy|acme-companion|certbot|kong|envoy|swag|nginx-proxy-manager)$/;
/** Nobody runs these for real: they catch mail, or play the part of a cloud. */
const STAND_INS = /(?:^|\/)(?:mailpit|mailhog|maildev|mailcatcher|inbucket|smtp4dev|localstack(?:-pro)?|azurite|fake-gcs-server|dynamodb-local|stripe-mock|stripe-cli|wiremock|mockserver|firebase-tools)$|emulators?$/;
const DEV = /(?:^|[\s:_=/-])dev(?:elopment)?(?:$|[\s:_-])/i;

/** Is a file meant for a server? By its name, a web server beside it, or a script that starts it there. */
export function onServer(graph: ProjectGraph, file: string): boolean {
  const beside = services(graph).filter((s) => s.file === file);
  return /prod|deploy|server|live/i.test(file) || beside.some((s) => PROXY.test(s.image) || s.ports.some((p) => /^(?:80|443)$/.test(p.host))) || runs(graph).some((c) => startsOnServer(c, file));
}

function startsOnServer(c: { file: string; text: string }, file: string): boolean {
  if (!/\bdocker(?:-|\s+)compose\b.*\bup\b/.test(c.text) || !(/\.github\/|deploy|release|provision|setup-server/i.test(c.file) || /\bssh\b/.test(c.text))) return false;
  const named = [...c.text.matchAll(/\s(?:-f|--file)[\s=]+["']?([^\s"']+)/g)].map((m) => m[1]!);
  const base = path.posix.basename(file);
  return named.length ? named.some((n) => n.includes('$') || path.posix.basename(n) === base) : /^(?:docker-)?compose\.ya?ml$/.test(base);
}

/** Does a compose file say that it is for a developer's computer, by what runs in it, or by a second file that holds the whole server? */
export function forDevelopment(graph: ProjectGraph, file: string): boolean {
  const all = services(graph);
  const signs = (s: Service) =>
    STAND_INS.test(s.image) ||
    /emulators?\b/.test(`${str(s.body, 'image')} ${str(s.body, 'command')}`) ||
    DEV.test(str(s.body, 'build.target')) ||
    /(?:^|\s)(?:run\s+|yarn\s+|next\s+)dev\b|\bnodemon\b|\s--reload\b|\bmanage\.py\s+runserver\b/.test([str(s.body, 'command'), ...items(s.body, 'command').map((n) => n.text ?? '')].join(' ')) ||
    [...s.env].some(([k, v]) => (/^(?:POSTGRES_DB|MYSQL_DATABASE|MARIADB_DATABASE|MONGO_INITDB_DATABASE)$/.test(k) && /(?:^|[_-])(?:dev|development|local)$/i.test(v.value)) || (/^(?:NODE|APP|FLASK|RAILS|DJANGO)_ENV$|^ENVIRONMENT$/.test(k) && /^(?:dev|development|local)$/i.test(v.value)));
  if (all.some((s) => s.file === file && signs(s))) return true;
  // What the author says at the top: "# Database for local development"
  const top = /^(?:\s*#[^\n]*\n)+/.exec(graph.read(file))?.[0] ?? '';
  if (/\blocal(?:ly)?\b|\blaptop\b|\bdevelopment\b|\bown computer\b/i.test(top) && !/\bprod|\bserver\b|\bdeploy/i.test(top)) return true;
  // A file for production that names an image for everything does not need this one.
  const dir = path.posix.dirname(file);
  return [...graph.files.keys()].some((f) => f !== file && path.posix.dirname(f) === dir && /compose[\w.-]*(?:prod|live)[\w.-]*\.ya?ml$/.test(f) && readYaml(graph.read(f)).every((doc) => [...(get(doc, 'services')?.map?.values() ?? [])].every((s) => get(s, 'image') ?? get(s, 'build'))));
}

function portOf(n: Node): Port[] {
  if (n.map) return [{ address: str(n, 'host_ip'), host: str(n, 'published'), container: Number(str(n, 'target')), line: n.line }];
  // `127.0.0.1:5432:5432/tcp`, `${BIND:-0.0.0.0}:5432:5432`, `[::1]:5432:5432`
  const parts = (n.text ?? '').replace(/\/(?:tcp|udp)$/, '').match(/\$\{[^}]*\}|\[[^\]]*\]|[^:]+/g) ?? [];
  const container = Number(/\d+/.exec(parts.at(-1)?.replace(/^\$\{[^}]*?:-(\d+)\}$/, '$1') ?? '')?.[0]);
  if (!container) return [];
  return [{ address: parts.length > 2 ? parts.slice(0, -2).join(':') : '', host: parts.length > 1 ? parts.at(-2)! : '', container, line: n.line }];
}

// Python packages are often installed under another name than the one in the import. `argon2-cffi` brings `argon2`,
// `passlib[bcrypt]` brings `bcrypt`. The table in data/python.ts holds the well-known ones; this covers the patterns behind the rest.
import type { ProjectGraph } from '../graph.js';

/** Modules whose package name cannot be guessed from the import. */
const BROUGHT_BY: Record<string, string[]> = {
  google: ['protobuf', 'googleapis-common-protos', 'grpcio-status', 'grpcio-tools'],
  gridfs: ['pymongo'],
  grpc: ['grpcio'],
  'grpc-tools': ['grpcio-tools'],
  memcache: ['python-memcached'],
  'mpl-toolkits': ['matplotlib'],
  ogr: ['gdal'],
  osgeo: ['gdal'],
  past: ['future'],
  pylab: ['matplotlib'],
  telebot: ['pytelegrambotapi'],
  tlz: ['toolz', 'cytoolz'],
};

/** What an extra installs, when that is not called like the extra. */
const EXTRA_BRINGS: Record<string, string[]> = {
  asyncio: ['greenlet'],
  crypto: ['cryptography'],
  email: ['email-validator', 'dns'],
  http2: ['h2'],
  postgresql: ['psycopg2'],
  socks: ['socksio'],
  standard: ['uvloop', 'httptools', 'websockets', 'watchfiles', 'yaml', 'dotenv', 'uvicorn', 'httpx', 'jinja2', 'multipart', 'email-validator'],
  all: ['uvicorn', 'httpx', 'jinja2', 'multipart', 'email-validator', 'yaml', 'orjson', 'ujson', 'itsdangerous'],
};

const MANIFEST = /(^|\/)(?:[\w.-]*requirements[\w.-]*\.(?:txt|in)|requirements\/[\w.-]+\.(?:txt|in)|pyproject\.toml|setup\.(?:py|cfg)|Pipfile|environment[\w.-]*\.ya?ml)$/;

const normal = (name: string) => name.toLowerCase().replace(/[-_.]+/g, '-');

const extrasOf = new WeakMap<ProjectGraph, Set<string>>();

/** The modules that the extras of this project install: `psycopg[pool]`, or `passlib = { extras = ["bcrypt"] }` in Poetry. */
function fromExtras(graph: ProjectGraph): Set<string> {
  let out = extrasOf.get(graph);
  if (out) return out;
  extrasOf.set(graph, (out = new Set()));
  for (const file of graph.files.keys()) {
    if (!MANIFEST.test(file)) continue;
    const text = graph.read(file);
    for (const m of [...text.matchAll(/(?<![\w.-])([A-Za-z][\w.-]{0,80})\[([\w ,.-]{1,200})\]/g), ...text.matchAll(/^([\w.-]{1,80})\s*=\s*\{[^}\n]*\bextras\s*=\s*\[([^\]\n]*)\]/gm)]) {
      for (const extra of m[2]!.split(',').map((e) => normal(e.replace(/["'\s]/g, ''))).filter(Boolean)) for (const name of [extra, `${normal(m[1]!)}-${extra}`, ...(EXTRA_BRINGS[extra] ?? [])]) out.add(name);
    }
  }
  return out;
}

/** Does a declared package bring this module, although it is called something else? */
export function comesUnderOtherName(graph: ProjectGraph, module: string): boolean {
  const name = normal(module);
  const plain = name.replace(/-/g, '');
  const known = BROUGHT_BY[name] ?? [];
  for (const dep of graph.pyDeps ?? []) {
    if (known.includes(dep)) return true;
    // `argon2-cffi`, `paho-mqtt`, and extensions, which install what they extend. Type stubs bring no code.
    if (dep.startsWith(`${name}-`) && !/-stubs?$/.test(dep)) return true;
    // `django-taggit` is `taggit`, `fpdf2` is `fpdf`, `biopython` is `bio`.
    const joined = dep.replace(/-/g, '');
    if (joined === `django${plain}` || (joined.startsWith(plain) && /^(?:\d|py|python)$/.test(joined.slice(plain.length)))) return true;
  }
  return fromExtras(graph).has(name);
}

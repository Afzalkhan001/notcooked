// Files and keys that the set-up gives away, while every route looks fine.
//   project-served: a static file server, a hosting config or an image that hands out a folder with private files in it.
//   bundledSecrets: a build config that writes a server key into the website's own code. public-secret reports these.
// Both work out what really ends up in front of a visitor, and say nothing when the files do not settle that.
import path from 'node:path';
import type { ProjectGraph } from '../graph.js';
import type { Finding } from '../types.js';
import { isPage, isTestFile, isTestPath } from '../util.js';
import { SKIP_DIRS } from '../walk.js';
import { finding, type Rule } from './rule.js';
import { flowOf } from './taint.js';
import { baseOf, dirOf, esc, isCode, listed, within } from './served/reading.js';
import { workingDir } from './served/folders.js';
import { aboutPeople, DATABASE, listsPeople, onDisk, type Private, privateFiles, serverOnly } from './served/private.js';
import { DEV_FILE, fromCode, fromHandlers, type Served } from './served/servers.js';
import { fromCommands, fromCompose, fromHosting, fromImages, fromNginx } from './served/hosting.js';
export { bundledSecrets } from './served/bundled.js';

// ---------------------------------------------------------------------------
// project-served
// ---------------------------------------------------------------------------

const WEIGHT = { secret: 0, data: 1, code: 2 };

/** The private files that this folder really hands out, the worst ones first. */
function exposed(graph: ProjectGraph, s: Served): Private[] {
  if (s.dir.split('/').some((p) => SKIP_DIRS.has(p))) return [];
  const all = new Map<string, Private>();
  for (const p of [...privateFiles(graph), ...onDisk(graph, s.dir)]) if (within(s.dir, p.path) && !all.has(p.path)) all.set(p.path, p);
  // The code reads a .env file that is not here, so there will be one where the app runs.
  const env = s.dir === '.' ? '.env' : `${s.dir}/.env`;
  if (s.from === 'server' && s.dotfiles && ![...all.values()].some((p) => p.kind === 'secret') && loadsEnv(graph, s.file) && within(s.dir, `${workingDir(graph, s.file)}/x`.replace(/^\.\//, ''))) all.set(env, { path: env, kind: 'secret', local: true });
  return [...all.values()]
    .filter((p) => {
      const sub = s.dir === '.' ? p.path : p.path.slice(s.dir.length + 1);
      const dot = sub.split('/').some((x) => x.startsWith('.'));
      return !((dot && !s.dotfiles) || (s.flat && sub.includes('/')) || (p.local && s.from === 'repo') || s.hidden?.(sub));
    })
    .sort((a, b) => WEIGHT[a.kind] - WEIGHT[b.kind] || Number(b.path === s.file) - Number(a.path === s.file) || a.path.split('/').length - b.path.split('/').length || (a.path < b.path ? -1 : 1));
}

/** load_dotenv() or require('dotenv').config(), for a key that only the server may know. */
function loadsEnv(graph: ProjectGraph, file: string): boolean {
  const f = graph.files.get(file);
  return !!f && f.facts.envUses.some((e) => serverOnly(e.name)) && /\bload_dotenv\s*\(|['"]dotenv(?:\/config)?['"]/.test(flowOf(graph).text(file));
}

function tell(graph: ProjectGraph, s: Served, list: Private[]): string {
  const names = list.slice(0, 3).map((p) => p.path);
  const worst = list[0]!;
  const place = s.dir === '.' ? 'the whole project folder' : `the folder ${s.dir}`;
  const gets = worst.kind === 'secret' ? 'Whoever does gets the keys and passwords in it.' : worst.kind === 'data' ? 'Whoever does gets the data of the app.' : 'Whoever does can read how your server works and look for weak spots.';
  const absent = worst.local && graph.files.get(worst.path)?.ignored !== false ? ` ${worst.path} is not in git, but ${s.from === 'server' ? 'it is handed out wherever the app runs with it' : 'it goes along when the site is published from a computer that has it'}.` : '';
  return `${s.what} puts ${place} on the web, so a stranger can download ${listed(names)} by typing the address. ${gets}${absent}`;
}

/** Source code alone matters less than data, and what git ignores may be missing when a build server publishes the site. */
function severityOf(s: Served, list: Private[]): Finding['severity'] {
  if (list.some((p) => p.kind !== 'code' && (s.from === 'server' || !p.local))) return 'critical';
  return s.from === 'server' || list[0]!.kind !== 'code' ? 'high' : 'medium';
}

function remedy(s: Served, list: Private[]): string {
  const move = s.from === 'server' || /^(?:npx|serve|http-server|python)/.test(s.what) ? 'Move the pages, styles and images into a folder of their own, such as public/, and serve only that folder.' : 'Put only the finished website in the folder you publish, such as dist/ or public/, and point this setting at it.';
  const keys = list.some((p) => p.kind === 'secret') ? ' Then replace every key and password that could be downloaded, because you cannot know who already did.' : '';
  return move + keys;
}

const STATIC_SITE = /^(?:next|vite|react-scripts|nuxt|astro|@sveltejs\/kit|gatsby|@docusaurus\/core|@vue\/cli-service|express|fastify|hono|koa|@remix-run\/[\w-]+|@react-router\/[\w-]+|@angular\/core)$/;

/** Databases, dumps, keys and lists of people lying in a folder that is meant for visitors. */
function* inPublicFolders(graph: ProjectGraph): Generator<Private> {
  const dirs = new Set<string>();
  for (const rel of graph.files.keys()) {
    const m = /^((?:[^/]+\/)*?)(public|static|public_html|htdocs)\//.exec(rel);
    if (m && !isTestPath(rel) && !DEV_FILE.test(rel)) dirs.add(m[1]! + m[2]!);
  }
  const python = ['flask', 'django', 'fastapi'].some((d) => graph.pyDeps?.has(d));
  for (const dir of dirs) {
    const deps = [...graph.depsFor(`${dir}/x`)].filter((d) => STATIC_SITE.test(d));
    const all = /^(?:public_html|htdocs)$/.test(baseOf(dir)) || (baseOf(dir) === 'static' && python) || deps.some((d) => !/^(?:express|fastify|koa)$/.test(d));
    if (!all && !deps.length && !graph.files.has('firebase.json')) continue;
    const lists = [...graph.files].filter(([rel, f]) => within(dir, rel) && listsPeople(graph, rel, f)).map(([rel]): Private => ({ path: rel, kind: 'data' }));
    for (const p of [...privateFiles(graph), ...onDisk(graph, dir), ...lists]) {
      // Express and its relatives keep back names that begin with a dot.
      if (!within(dir, p.path) || p.kind === 'code' || p.local || (!all && p.path.slice(dir.length).includes('/.'))) continue;
      if (p.kind === 'data' && (/sample|demo|example|chinook|northwind|template|fixture|mock|seed/i.test(p.path) || (DATABASE.test(p.path) && !aboutPeople(graph, p.path)) || usedByPages(graph, p.path))) continue;
      yield p;
    }
  }
}

/** A page that loads this file itself was given it on purpose: a map, a search index, a database that runs in the browser. */
function usedByPages(graph: ProjectGraph, rel: string): boolean {
  if (DATABASE.test(rel) && graph.anyDep(/^(?:sql\.js|sql\.js-httpvfs|@sqlite\.org\/sqlite-wasm|wa-sqlite|absurd-sql|@duckdb\/duckdb-wasm|sqlocal)$/)) return true;
  const name = baseOf(rel);
  // fetch(`/api/${name}.json`) and '/api/' + name + '.json' ask for it as well.
  const folder = dirOf(rel).replace(/^(?:[^/]+\/)*?(?:public|static|public_html|htdocs)(?=\/|$)/, '');
  const built = new RegExp(`${esc(folder)}/(?:\\$\\{[^}]+\\}|["'\`]\\s*\\+[^+\\n]+\\+\\s*["'\`])${esc(path.posix.extname(rel))}`);
  return [...graph.files].some(([other, f]) => {
    if (other === rel || !(isCode(f) || isPage(other) || /\.(?:vue|svelte|astro)$/.test(other)) || isTestFile(other)) return false;
    const text = graph.read(other);
    return text.includes(name) || built.test(text);
  });
}

export const projectServed: Rule = {
  id: 'project-served',
  family: 'security',
  severity: 'high',
  title: 'Private files handed out as web pages',
  description: 'A static file server that points at the project folder gives every file in it to whoever asks: server code, the database file, sometimes .env with all keys.',
  run({ graph }) {
    const out: Finding[] = [];
    const shown = new Set<string>();
    for (const p of inPublicFolders(graph)) {
      if (shown.has(p.path)) continue;
      shown.add(p.path);
      const gets = p.kind === 'secret' ? 'and use the keys in it' : 'with all the data in it';
      out.push(finding(this, p.path, 1, `${p.path} lies in a folder whose files are handed to every visitor as they are, so anyone who guesses the address can download it ${gets}.`, `Move the file out of that folder and delete it from the published site.${p.kind === 'secret' ? ' Then replace the keys in it, because you cannot know who already has them.' : ' Keep backups and exports in private storage.'}`, p.kind === 'secret' ? 'critical' : 'high'));
    }
    for (const s of [...fromCode(graph), ...fromHandlers(graph), ...fromHosting(graph), ...fromImages(graph), ...fromCompose(graph), ...fromNginx(graph), ...fromCommands(graph)]) {
      const list = exposed(graph, s).filter((p) => !shown.has(p.path));
      if (!list.length || out.some((o) => o.file === s.file && o.line === s.line)) continue;
      out.push(finding(this, s.file, s.line, tell(graph, s, list), remedy(s, list), severityOf(s, list)));
    }
    return out;
  },
};

// browser-login: a password that only the page checks.
import { firstArg, lineAt } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { readExpr } from '../expressions.js';
import { insideDevBlock } from '../mounts.js';
import { finding, type Rule } from '../rule.js';
import { blank, scopeEnd, snake } from './reading.js';
import { Browser, browserOf, MARKUP } from './browser.js';
import { comparisons, isJoinCode, isTyped, type Known, passwordPair, PUBLIC_ENV, WORKPLACE } from './compared.js';
import { letsIn, whenRight } from './unlocked.js';

/** The same in the words of a page, where "our friendly staff" says nothing. */
const SAYS_WORKPLACE = /\badmin|\bdashboard|\bback[- ]?office|\bpayroll/i;
const LOADS = /\.\s*select\s*\(|\bgetDocs?\s*\(|\bonSnapshot\s*\(|\b(?:useQuery|useSWR)\s*[<(]|\baxios\s*\.\s*get\s*\(|\bfetch\s*\((?![^;]{0,200}method\s*:\s*['"](?:POST|PUT))/;
const GAME = /puzzle|quiz|riddle|escape.?room|easter.?egg|treasure|scavenger|(?:^|[\W_])(?:game|level)s?(?:$|[\W_A-Z])/i;

/** Is there more behind this password than a page to look at? */
function guardsSomething(b: Browser, file: string): boolean {
  const near = new Set<string>([file]);
  const uses = (rel: string) => {
    for (const local of b.imports(rel).keys()) {
      const to = b.origin(rel, local)?.file;
      if (to && near.size < 60) near.add(to);
    }
  };
  uses(file);
  // `<PasswordGate><App /></PasswordGate>`: what it guards is known to the file that uses it.
  for (const other of b.files) {
    if (near.size >= 60) break;
    for (const local of b.imports(other).keys())
      if (b.origin(other, local)?.file === file) {
        near.add(other);
        uses(other);
        break;
      }
  }
  return [...near].some((rel) => WORKPLACE.test(rel) || WORKPLACE.test(b.text(rel)) || LOADS.test(b.text(rel)) || (MARKUP.test(rel) && SAYS_WORKPLACE.test(b.graph.read(rel).replace(/<!--[\s\S]*?-->/g, ''))));
}

interface Login {
  file: string;
  line: number;
  known: Known;
  /** Asks the database for a row with this password: which table. */
  table?: string;
  serious: boolean;
}

/** `.eq('password', password)` straight from the page: to answer, the table has to be open to people who are not signed in. */
function* passwordQueries(b: Browser, file: string): Generator<{ at: number; end: number; table: string; field: string }> {
  const text = b.text(file);
  for (const m of text.matchAll(/\.\s*eq\s*\(\s*['"`]([\w.]+)['"`]\s*,\s*|\bwhere\s*\(\s*['"`](\w+)['"`]\s*,\s*['"`]==['"`]\s*,\s*|\.\s*match\s*\(\s*\{(?:[^{}]*,)?\s*(?=(\w*(?:pass|pwd|pin)\w*)\s*[,}:])(?:\w+\s*:\s*)?/gi)) {
    const field = (m[1] ?? m[2] ?? m[3])!;
    if (!/^(?:\w+_)?(?:pass_?word|pass_?code|pwd|pin|pin_?code)(?:_hash)?$/.test(snake(field)) || !isTyped(b, file, firstArg(readExpr(text, m.index + m[0].length, 'js')), m.index)) continue;
    const before = text.slice(Math.max(0, m.index - 600), m.index);
    const table = !m[2] ? /\.\s*from\s*\(\s*['"`](\w+)['"`]\s*\)\s*\.\s*(select|update|delete)\b(?![\s\S]*\.\s*from\s*\()/.exec(before) : /\bcollection\s*\(\s*[\w$.]+\s*,\s*['"`]([\w-]+)['"`]\s*\)(?![\s\S]*\bcollection\s*\()/.exec(before);
    if (!table || /^(?:update|delete)$/.test(table[2] ?? '') || isJoinCode(field, table[1])) continue;
    const start = m.index - before.length + table.index;
    yield { at: m.index, end: start + readExpr(text, start, 'js').length, table: `the ${m[2] ? 'collection' : 'table'} ${table[1]}`, field };
  }
}

const logins = new WeakMap<ProjectGraph, Login[]>();

/** Every password that is compared in the browser and opens something. One per file: two checks side by side are one lock. */
export function browserLogins(graph: ProjectGraph): Login[] {
  let out = logins.get(graph);
  if (out) return out;
  logins.set(graph, (out = []));
  const b = browserOf(graph);
  for (const file of b.files) {
    const raw = graph.read(file);
    if (!/pass|pin|pwd|\bpw|code|secret|key/i.test(raw) || !/[=!]==?|\.\s*(?:includes|has|indexOf|eq|match|compare\w*)\s*\(|where\s*\(|switch\s*\(/.test(raw)) continue;
    const text = b.text(file);
    const lines = text.split('\n');
    // `import.meta.env.VITE_PIN` is a value here, and not a question about the environment.
    const plain = lines.map((l) => l.replace(new RegExp(PUBLIC_ENV.source, 'g'), 'x').replace(/\benvironment\s*\.\s*(?!production\b|dev|prod|stag|env|name\b)\w+/g, 'x'));
    const skip = (at: number) => {
      const line = lineAt(text, at);
      const near = lines.slice(Math.max(0, line - 2), line + 1).join('\n');
      return insideDevBlock(plain, line) || /\bdemo\b|demo@|\bguest\b|isDemo/i.test(near);
    };
    const hit = [...first(comparisons(b, file), (c) => !skip(c.from) && letsIn(b, file, c.then ?? whenRight(b, file, c.from, c.to, c.right)))][0];
    const inTemplate = hit ? undefined : templateCheck(b, file);
    const asked = hit || inTemplate ? undefined : [...first(passwordQueries(b, file), (q) => !skip(q.at) && letsIn(b, file, text.slice(q.end, scopeEnd(text, q.end))))][0];
    const at = hit?.from ?? inTemplate?.at ?? asked?.at;
    if (at === undefined) continue;
    const game = GAME.test(`${file} ${raw.slice(0, 20_000)}`);
    // A password that the server keeps for one record is there to guard something.
    const serious = guardsSomething(b, file) || (hit?.known.how === 'given' && !game);
    if (!serious && game) continue;
    out.push({ file, line: inTemplate ? inTemplate.line : lineAt(text, at + /^\s*/.exec(text.slice(at))![0].length), known: hit?.known ?? inTemplate?.known ?? { how: 'rows', name: asked!.field, file, at }, table: asked?.table, serious });
  }
  return out;
}

function* first<T>(items: Iterable<T>, test: (item: T) => boolean): Generator<T> {
  for (const x of items)
    if (test(x)) {
      yield x;
      return;
    }
}

/** `<div v-if="pin === '4821'">`, `{#if password === SECRET}` */
function templateCheck(b: Browser, file: string): { at: number; line: number; known: Known } | undefined {
  if (!/\.(?:vue|svelte|html?)$/i.test(file)) return undefined;
  const raw = b.graph.read(file).replace(/<!--[\s\S]*?-->/g, blank);
  for (const m of raw.matchAll(/\b(?:v-if|v-show|x-show|x-if|\*ngIf)\s*=\s*"([^"]*)"|\{#if\s+([^}]*)\}/g)) {
    const condition = (m[1] ?? m[2])!;
    const pair = /([\w$.]+)\s*===?\s*('[^']*'|[\w$.]+)/.exec(condition);
    const k = pair && passwordPair(b, file, pair[1]!, pair[2]!, 0);
    if (k) return { at: 0, line: lineAt(raw, m.index), known: k };
  }
  return undefined;
}

export const browserLogin: Rule = {
  id: 'browser-login',
  family: 'security',
  severity: 'critical',
  title: 'Password checked in the browser',
  description: 'A password or PIN that the page itself compares is no lock: every visitor downloads the code that compares it, can read it there, and can skip the check.',
  run({ graph }) {
    const b = browserOf(graph);
    const there = graph.anyDep('react-native') || graph.anyDep('expo') ? 'on the visitor’s own device' : 'in the visitor’s browser';
    return browserLogins(graph).map((l) => {
      const { how, name, file, at } = l.known;
      const line = b.line(file, at);
      const where = file === l.file && line === l.line ? 'right here in the code' : `in the code (${file}:${line})`;
      const why = l.table
        ? `This page looks the password up in ${l.table} straight from the visitor’s browser. For that to work, people who are not signed in must be able to read it, passwords included.`
        : how === 'rows'
          ? `The stored ${name} values are sent to the visitor’s browser and compared there. Anyone can read them all in the browser’s developer tools before typing anything.`
          : how === 'given'
          ? `The right ${name} is sent to the visitor’s browser together with the page (${file}:${line}) and compared there. Anyone can read it in the browser’s developer tools before typing anything.`
          : how === 'public'
            ? `The password is compared ${there}. ${name} is copied into the code that every visitor downloads, so anyone can read it there or skip the check.`
            : `The password is compared ${there}, and it stands ${where}, which every visitor downloads. Anyone can read it there or skip the check.`;
      if (!l.serious)
        return finding(
          this,
          l.file,
          l.line,
          why,
          'This is fine for a surprise or a page that is not ready yet, and nothing more: do not put anything private behind it. If the page has to stay private, use the password protection of your host, or let your server check the password before it sends the page.',
          'medium',
        );
      return finding(
        this,
        l.file,
        l.line,
        why,
        'Let your server check the password against a hashed copy (a scrambled form that cannot be turned back), or use a sign-in service such as Supabase Auth, Clerk or Firebase. Then make every route that returns or changes data check who is signed in, and replace this password, because it has been public.',
      );
    });
  },
};

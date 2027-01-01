// What a value is, as far as the files say, and the lists that resources are made from. Loops, modules and the defaults of
// variables are followed. What nobody can know from the files stays unknown, and a rule must be silent then.
import type { ProjectGraph } from '../graph.js';
import { get, items, type Loop, type Node, readLoop, str, walk } from '../parse/config.js';
import { homeOf, infra, type Resource } from './read.js';

/** Where a value is read: names mean something else in another file. */
type Where = Pick<Resource, 'file' | 'from'>;
/** Variables may point at each other in a circle. */
const DEEP = 6;
const unknown = (line: number): Node => ({ line, text: '?' });

/** What the callers of a part of the project hand over under this name, and the file of each. */
function given(graph: ProjectGraph, r: Where, name: string, depth: number): Array<{ where: Where; node: Node }> {
  return infra(graph).modules.flatMap((m) => {
    if (m.from !== r.from || m.target !== homeOf(r) || !get(m.body, name)) return [];
    return spread(graph, m, m.body, depth).map((body) => ({ where: { file: m.file, from: m.from }, node: get(body, name)! }));
  });
}

/** The name of a variable and what is read from it: `var.nets[0].cidr`, `local.nets`, `nets[0].cidr`, `[parameters('nets')]`. */
function variable(r: Where, text: string, quoted = false): { name: string; rest: string; local: boolean } | undefined {
  const m =
    r.from === 'terraform' ? /^(?:\w+\(\s*)?(var|local)\.([\w-]+)((?:\.[\w-]+|\[\d+\])*)\s*\)?$/.exec(text)
    : r.from === 'bicep' && !quoted ? /^()([A-Za-z_]\w*)((?:\.\w+|\[\d+\])*)$/.exec(text)
    : r.from === 'arm' ? /^\[()parameters\('([^']+)'\)((?:\.\w+|\[\d+\])*)\]$/.exec(text)
    : null;
  return m ? { name: m[2]!, rest: m[3]!.replace(/\[(\d+)\]/g, '.$1').slice(1), local: m[1] === 'local' } : undefined;
}

/** What a value is. Undefined means that nobody can know from here. With `named`, items of a list that only name something else (`aws_iam_role.app.arn`) stay in it. */
export function known(graph: ProjectGraph, r: Where, node: Node | undefined, depth = 0, named = false): Node | undefined {
  if (!node || depth > DEEP) return undefined;
  if (node.map) return node;
  if (node.list) return { ...node, list: node.list.map((n) => known(graph, r, n, depth + 1, named) ?? (named ? n : undefined)).filter((n) => n !== undefined) };
  const text = node.text ?? '';
  const keep = (found: Node | undefined, from: Where): Node | undefined => {
    const v = known(graph, from, found, depth + 1, named);
    return v && { ...v, line: node.line, file: v.file ?? found?.file };
  };
  if (r.from === 'cloudformation') {
    if (node.tag === 'Ref') return keep(infra(graph).scopes.get(r.file)?.values.get(text), r);
    return node.tag && node.tag !== 'Sub' ? undefined : node;
  }
  // `"${var.open}"` is the variable itself, and `"${var.name}-db"` is a text.
  const whole = r.from === 'terraform' && node.quoted ? /^\$\{\s*([^{}]+?)\s*\}$/.exec(text)?.[1] : text;
  if (whole === undefined) return node;
  const v = variable(r, whole, node.quoted);
  if (v) {
    const all = v.local ? [] : given(graph, r, v.name, depth + 1);
    for (const g of all) {
      const from = known(graph, g.where, g.node, depth + 1, named);
      if (from) return { ...((v.rest ? get(from, v.rest) : from) ?? from), line: node.line, file: from.file ?? g.where.file };
    }
    const scope = infra(graph).scopes.get(homeOf(r));
    const found = all.length ? undefined : (v.local ? scope?.locals : scope?.values)?.get(v.name);
    if (found) return keep(v.rest ? get(found, v.rest) : found, r);
    // `none`, `true` and `null` look like names in Bicep.
    if (r.from !== 'bicep' || all.length) return undefined;
  }
  if (r.from === 'arm') return /^\[(?!\[)/.test(text) ? undefined : node;
  if (r.from !== 'terraform' && node.quoted) return node;
  if (/^(?:true|false|null|none|-?[\d.]+)$/i.test(whole)) return node;
  // `each.value.open ? "blob" : "private"`
  const choice = r.from === 'code' ? null : /^([^?]{1,200}?)\s*\?\s*(["'][^"']*["']|[\w.[\]]+)\s*:\s*(["'][^"']*["']|[\w.[\]]+)$/.exec(whole);
  const answer = choice && known(graph, r, { line: node.line, text: choice[1] }, depth + 1)?.text;
  if (answer !== 'true' && answer !== 'false') return undefined;
  const taken = choice![answer === 'true' ? 2 : 3]!;
  const literal = /^["']/.test(taken);
  return known(graph, r, { line: node.line, text: literal ? taken.slice(1, -1) : taken, quoted: literal, place: node.place }, depth + 1);
}

/** The texts of a list or a single value. Parts that nobody can know from here are left out. */
export const texts = (graph: ProjectGraph, r: Where, node: Node | undefined): string[] => items(known(graph, r, node)).map((n) => n.text ?? '').filter(Boolean);

/** ` (the value comes from infra/variables.tf)`, for messages about values that were followed. */
export const origin = (r: Pick<Resource, 'file'>, value: Node | undefined): string => (value?.file && value.file !== r.file ? ` (the value comes from ${value.file})` : '');

/** Where to point for a value: at the entry of the list that a loop took it from, or else at the line that uses it. */
export const spot = (r: Pick<Resource, 'file'>, value: Node, line = value.line): { file: string; line: number; note: string } => (value.place ? { ...value.place, note: '' } : { file: r.file, line, note: origin(r, value) });

/** Callers that hand over the same thing lead to one place. It is reported once. */
export const oncePerPlace = <T extends { file: string; line: number }>(all: T[]): T[] => all.filter((f, i) => all.findIndex((x) => x.file === f.file && x.line === f.line) === i);

// ---------------------------------------------------------------------------
// Lists that something is made from
// ---------------------------------------------------------------------------

interface Entry {
  key: string;
  value: Node;
}

/** One entry with everything in it followed, and the place of each part. `home` is the file that the lines count in. */
function settle(graph: ProjectGraph, r: Where, node: Node, home: string, depth: number): Node {
  const v = node.map || node.list ? node : known(graph, r, node, depth);
  if (!v || depth > DEEP) return unknown(node.line);
  const file = v === node ? home : (v.file ?? home);
  const inner = (n: Node) => settle(graph, { ...r, file: n.file ?? (v === node ? r.file : file) }, n, file, depth + 1);
  const place = node.place ?? { file: home, line: node.line };
  if (v.map) return { ...v, place, map: new Map([...v.map].map(([k, n]) => [k, inner(n)])) };
  return v.list ? { ...v, place, list: v.list.map(inner) } : { ...v, place };
}

/** The entries of a list or a map, from every caller that hands one over. Empty when nobody can know them. */
function entries(graph: ProjectGraph, r: Where, node: Node | undefined, depth: number): Entry[] {
  if (!node || depth > DEEP) return [];
  const text = node.quoted ? '' : (node.text ?? '');
  // `{ for n in var.nets : n.name => n }` and `[for n in var.nets : n]` keep every entry as it is.
  const same = /^[{[]\s*for\s+(?:\w+\s*,\s*)?(\w+)\s+in\s+([^:\n]+?)\s*:\s[^]*?(?<![\w.])(\w+)\s*[}\]]$/.exec(text);
  if (same) return same[1] === same[3] && !/\sif\s/.test(text) ? entries(graph, r, { line: node.line, text: same[2] }, depth + 1) : [];
  // Bicep: the entries of a map, each with its `key` and its `value`
  const pairs = /^items\(\s*([\w.]+)\s*\)$/.exec(text);
  if (pairs) return entries(graph, r, { line: node.line, text: pairs[1] }, depth + 1).map((e) => ({ key: e.key, value: pair(e) }));
  const v = variable(r, text);
  const callers = v && !v.local && !v.rest ? given(graph, r, v.name, depth + 1) : [];
  if (callers.length) return callers.flatMap((c) => entries(graph, c.where, c.node, depth + 1));
  const list = known(graph, r, node, depth + 1);
  const home = list?.file ?? r.file;
  const one = (key: string, n: Node): Entry => {
    const value = settle(graph, { ...r, file: n.file ?? home }, n, home, depth + 1);
    // A bare `443` in a list of numbers says little by itself: the line that uses it is the place to look at. `claims = "blob"` says enough.
    return { key, value: value.map || value.list || list?.map ? value : { ...value, place: undefined, file: value.file ?? list!.file } };
  };
  if (list?.map) return [...list.map].map(([k, n]) => one(k, n));
  return (list?.list ?? []).map((n, i) => one(n.text ?? String(i), n));
}

const pair = (e: Entry): Node => ({ line: e.value.line, map: new Map([['key', { line: e.value.line, text: e.key, quoted: true }], ['value', e.value]]) });
const PATH = String.raw`((?:\.[\w-]+|\[["'][^"'\]]+["']\]|\[\d+\])*)`;

/** Puts an entry in place of its name: `each.value.cidr`, `item.cidr`, `lookup(each.value, "cidr", null)`. */
function fill(node: Node, name: string, entry: Node): Node {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const at = (path: string, key = ''): Node | undefined => {
    const keys = `${path.replace(/\[["']?([^"'\]]+)["']?\]/g, '.$1')}${key && `.${key}`}`.slice(1);
    return keys ? get(entry, keys) : entry;
  };
  const whole = new RegExp(`^(?:\\$\\{|\\[)?\\s*(?:(lookup|try)\\(\\s*)?${escaped}${PATH}(?:\\s*,\\s*(?:["'](\\w+)["'])?[^()]*)?(?:\\))?\\s*[}\\]]?$`);
  const part = new RegExp(`\\$\\{\\s*${escaped}${PATH}\\s*\\}|(?<![\\w.])${escaped}(?![\\w-])${PATH}`, 'g');
  const go = (n: Node): Node => {
    if (n.map) return { ...n, map: new Map([...n.map].map(([k, v]) => [k, go(v)])) };
    if (n.list) return { ...n, list: n.list.map(go) };
    const text = n.text ?? '';
    if (!text.includes(name)) return n;
    // `name: 'item'` is that word. Only `${item}` and `[parameters(…)]` stand for something.
    const m = n.quoted && !/^(?:\$\{|\[)/.test(text) ? null : whole.exec(text);
    if (m) {
      const found = at(m[2]!, m[1] === 'lookup' ? m[3] : '');
      return found ? { ...found, line: n.line } : unknown(n.line);
    }
    let place: Node['place'];
    const filled = text.replace(part, (all: string, inside: string | undefined, bare: string | undefined) => {
      // A name inside a text means nothing, only `${name}` does.
      if (inside === undefined && n.quoted) return all;
      const found = at((inside ?? bare)!);
      if (found?.text === undefined || found.text === '?') return all;
      place ??= found.place;
      return inside === undefined && found.quoted ? `"${found.text}"` : found.text;
    });
    return { ...n, text: filled, place };
  };
  return go(node);
}

/** The list that something is made from, and the name of one entry in its settings. */
function loopOf(r: Where & { loop?: Loop }, body: Node): (Loop & { paired?: boolean }) | undefined {
  if (r.loop) return r.loop;
  const each = r.from === 'terraform' ? get(body, 'for_each') : undefined;
  if (each) return { item: 'each', list: each, paired: true };
  if (!(r.from === 'terraform' ? get(body, 'count') : r.from === 'arm' && get(body, 'copy'))) return undefined;
  // `var.nets[count.index].cidr`, `[parameters('nets')[copyIndex()].start]`
  for (const { node } of walk(body)) {
    const m = /((?:var|local)\.[\w.-]+)\[count\.index\]|(parameters\('[^']+'\))\[copyIndex\([^()]*\)\]/.exec(node.text ?? '');
    if (m) return { item: m[0], list: { line: node.line, text: m[1] ?? `[${m[2]}]` } };
  }
  return undefined;
}

/** What stands in a loop, once for every entry. Without a loop, or when nobody can know the list, it comes back as it is. */
function spread(graph: ProjectGraph, r: Where & { loop?: Loop }, body: Node, depth: number): Node[] {
  const loop = depth > DEEP ? undefined : loopOf(r, body);
  const all = loop ? entries(graph, r, loop.list, depth + 1) : [];
  return all.length ? all.map((e) => fill(body, loop!.item, loop!.paired ? pair(e) : e.value)) : [body];
}

/** What stands in a part of the project that several callers use, once with what each of them hands over. `known` follows a single caller by itself. */
function perCaller(graph: ProjectGraph, r: Resource): Node[] {
  const callers = infra(graph).modules.filter((m) => m.from === r.from && m.target === homeOf(r)).flatMap((m) => spread(graph, m, m.body, 1).map((body) => ({ m, body })));
  if (callers.length < 2) return [r.outer];
  const written = [...walk(r.outer)].map(({ node }) => node.text ?? '').join('\n');
  const name = (key: string) => (r.from === 'terraform' ? `var.${key}` : key);
  const keys = [...new Set(callers.flatMap((c) => [...(c.body.map?.keys() ?? [])]))].filter((k) => written.includes(name(k)));
  if (!keys.length) return [r.outer];
  const defaults = infra(graph).scopes.get(homeOf(r))?.values;
  return callers.map(({ m, body }) =>
    keys.reduce((outer, key) => {
      const own = get(body, key);
      const start = own ? undefined : defaults?.get(key);
      return fill(outer, name(key), own ? settle(graph, m, own, m.file, 1) : start ? settle(graph, r, start, start.file ?? r.file, 1) : unknown(r.line));
    }, r.outer),
  );
}

const made = new WeakMap<Resource, Resource[]>();

/** A resource once for every caller of its module and every entry of the list that it is made from, with their values filled in. */
export function instances(graph: ProjectGraph, r: Resource): Resource[] {
  const done = made.get(r);
  if (done) return done;
  const all = perCaller(graph, r).flatMap((o) => spread(graph, r, o, 0)).map((outer) => (outer === r.outer ? r : { ...r, outer, body: r.body === r.outer ? outer : get(outer, 'properties')!, name: (r.from === 'bicep' && str(outer, 'name')) || r.name }));
  made.set(r, all);
  return all;
}

/** The parts of one kind below a node, written out, handed over, or made in a loop: `dynamic "ingress" { … }`, `[for rule in rules: { … }]`. */
export function blocks(graph: ProjectGraph, r: Where, node: Node | undefined, path: string): Node[] {
  const [name = '', ...rest] = path.split('.');
  const plain = get(node, name);
  const direct = plain?.text !== undefined && !plain.quoted ? entries(graph, r, plain, 0).map((e) => e.value) : items(plain);
  const all = direct.flatMap((n) => {
    const made = readLoop(n);
    return made ? spread(graph, { ...r, loop: made.loop }, made.body, 0) : [n];
  });
  for (const d of items(node, 'dynamic')) {
    const content = d.tag === name ? items(d, 'content')[0] : undefined;
    if (content) for (const e of entries(graph, r, get(d, 'for_each'), 0)) all.push({ ...fill(content, str(d, 'iterator') || name, pair(e)), line: d.line });
  }
  return rest.length ? all.flatMap((n) => blocks(graph, r, n, rest.join('.'))) : all;
}

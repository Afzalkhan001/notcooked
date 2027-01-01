// A function that starts for each new file, and saves its result where new files start it. The function is followed with a
// made-up file: if the name of its result would start it again, and nothing in the code turns that name away, it never ends.
import type { ProjectGraph } from '../../graph.js';
import { isPractice } from '../../infra.js';
import { get, items, type Node, readJson, str } from '../../parse/config.js';
import type { Finding } from '../../types.js';
import { branches, topOf } from '../branches.js';
import { readExpr } from '../expressions.js';
import { callsTo, eachUnit } from '../injection.js';
import { finding, type Rule } from '../rule.js';
import { type Flow, flowOf, type Unit } from '../taint.js';
import { type Args, chainStart, Evaluator } from './evaluate.js';
import { ends, inSwitch } from './guards.js';
import { savedAt, SAVES_FILE } from './stores.js';
import { googleSources, isHandler, isSame, READS, type Source, sources } from './triggers.js';
import { beginning, DEFAULT_BUCKET, ending, Fields, type Frame, Lambda, type Place, text, Unknown, type Value } from './values.js';

/** Stands for the bucket that the event names. */
const HERE = '\uE000';

/** A function that a file store starts. */
interface Start {
  fn: Lambda | Unit;
  given: Value[];
  known: (name: string) => Frame['known'];
  samples: string[];
  /** Would a file with this name start the function too? */
  passes: (name: string, before: string, ev: Evaluator) => boolean;
  isHere: (p: Place) => boolean;
  /** A copy inside a bucket starts nothing when only uploads do. */
  copies: boolean;
  message: string;
  fix: string;
  severity?: Finding['severity'];
}

const TEXTS = {
  aws: {
    message: 'This function runs for every new file in a bucket, and saves its result in the same bucket. Each result starts the function again. AWS stops most such loops after about 16 rounds, but every upload is paid for many times, and the bucket fills with copies of copies.',
    fix: 'Write to a second bucket. If it has to be one bucket, start the function only for one folder (a prefix such as `incoming/`) and save results in another.',
    severity: 'medium' as const,
  },
  google: {
    message: 'This function runs for every new file, and saves its result in the same place. Each result starts the function again, without end. You pay for every round, and the storage fills up.',
    fix: 'Return at once when the file is a result already, for example `if (name.startsWith("thumbs/")) return;`, or save results in another bucket.',
  },
  azure: {
    message: 'This function runs for every new file in a container, and saves its result where new files start it. Each result starts the function again, without end. You pay for every round.',
    fix: 'Save results in another container, for example `images-small` instead of `images`, or return at once when the name shows that the file is a result already.',
  },
};

const KINDS = ['.jpg', '.png', '.pdf', '.mp4', '.csv', '.json', '.txt', '.docx', '.mp3', '.zip', '.webp', '.wav', '.xlsx', '.xml', ''];
const MEDIA = /\.(?:jpe?g|png|webp|gif|avif|tiff?|mp4|webm|mov|pdf)$/i;
const family = (name: string) => (MEDIA.test(name) ? 'media' : (/\.\w+$/.exec(name)?.[0] ?? ''));

/** Names of files that would start a function with these filters. */
function samplesFor(filters: string[]): string[] {
  const start = filters.filter((f) => f.startsWith('^')).map((f) => f.slice(1)).sort((a, b) => b.length - a.length)[0] ?? (filters.includes('?') ? 'in9/' : '');
  const end = filters.find((f) => f.endsWith('$'))?.slice(0, -1) ?? '';
  return (end.includes('.') ? [end] : KINDS.map((k) => k + end)).flatMap((kind) => ['q7x/', ''].map((folder) => `${start}${start && folder && !start.endsWith('/') ? '/' : ''}${folder}z9k${kind}`));
}

/** Nobody knows the filter, so the result has to stay in the folder and be the same kind of file. */
const filtered = (filters: string[]): Start['passes'] => (name, before, ev) =>
  filters.every((f) => (f === '?' ? !ev.missed && name.startsWith(/^[^/]*\//.exec(before)?.[0] ?? before) && family(name) === family(before) : f.startsWith('^') ? beginning(name, f.slice(1)) === true : ending(name, f.slice(0, -1)) === true));

const settingIn = (trail: string) => /(?:^|\.)env(?:iron)?\.(\w+)$/.exec(trail)?.[1];
/** What the settings of the function say. */
function setting(source: Source | undefined, trail: string): Value | undefined {
  const node = source?.env.get(settingIn(trail) ?? '');
  if (!node) return undefined;
  return isSame(source!, node) ? HERE : node.text && !/[${}]|^\w+(?:\.[\w-]+)+$/.test(node.text) ? node.text : undefined;
}
const inBucket = (ids: string[]) => (p: Place) => p.container === HERE || ids.includes(text(p.container) ?? '');

// ---------------------------------------------------------------------------
// Which functions are started
// ---------------------------------------------------------------------------

function* awsStarts(graph: ProjectGraph, flow: Flow, all: Source[]): Generator<Start> {
  const files = new Map<string, Unit[]>();
  eachUnit(graph, /PutObject|CopyObject|putObject|copyObject|put_object|copy_object|upload_file|\bUpload\(|\bObject\(|\bRecords\b|\bdetail\b/, true, (_, u) => void (isPractice(u.file) || files.set(u.file, [...(files.get(u.file) ?? []), u])));
  for (const [file, units] of files) {
    if (!READS.s3.test(flow.text(file))) continue;
    const mine: Array<Source | undefined> = all.filter((s) => s.what === 's3' && !/removed/i.test(s.events) && (s.handler ? isHandler(s, file) : [...s.env.keys()].some((k) => flow.text(file).includes(k))));
    // Functions that start when a file is deleted are not started by a new one.
    if (!mine.length && all.some((s) => s.what === 's3' && s.handler && isHandler(s, file))) continue;
    for (const source of mine.length ? mine : [undefined]) {
      const name = source?.handler.split('.').at(-1);
      const named = units.filter((u) => u.name === name);
      const filters = source?.filters ?? ['?'];
      for (const fn of named.length ? named : units.filter((u) => /\bRecords\b|\bdetail\b/.test(u.text)))
        yield {
          fn,
          given: [new Unknown('event'), new Unknown('context')],
          known: (key) => (trail) => (/(?:^|\.)(?:s3|detail)\.object\.key$/.test(trail) ? key : /(?:^|\.)(?:s3|detail)\.bucket\.name$/.test(trail) ? HERE : /\.eventName$/.test(trail) ? 'ObjectCreated:Put' : setting(source, trail)),
          samples: samplesFor(filters),
          passes: filtered(filters),
          isHere: inBucket(source?.ids ?? []),
          copies: !!source && !/put\b|post\b/i.test(source.events),
          ...TEXTS.aws,
        };
    }
  }
}

/** The function that is handed over here: written in place, or named. */
function handed(flow: Flow, file: string, v: Value | undefined): Lambda | Unit | undefined {
  return v instanceof Lambda ? v : v instanceof Unknown && v.trail ? flow.resolve(file, v.trail.replace(/^.*\./, '')) : undefined;
}
const NOTHING: Args = { get: () => undefined, named: () => undefined };
const still = (u: Unit): Frame => ({ u, given: new Map(), known: () => undefined });

/** Cloud Functions, also those of Firebase. */
function* googleStarts(graph: ProjectGraph, flow: Flow, ev: Evaluator): Generator<Start> {
  const all = googleSources(graph);
  const start = (fn: Lambda | Unit, source: Source | undefined, bucket?: string): Start => ({
    fn,
    given: [new Unknown('event'), new Unknown('context')],
    known: (name) => (trail) => (/^event(?:\.data)?\.name$/.test(trail) ? name : /^event(?:\.data)?\.bucket$/.test(trail) ? HERE : setting(source, trail)),
    samples: samplesFor([]),
    passes: () => true,
    isHere: inBucket([...(source?.ids ?? []), ...(bucket ? [bucket] : [])]),
    copies: true,
    ...TEXTS.google,
  });
  const hits: Start[] = [];
  const done = new Set<string>();
  const add = (fn: Lambda | Unit | undefined, name: string, bucket?: string) => {
    const mine = all.filter((s) => s.handler === name);
    done.add(name);
    if (!fn || (mine.length && mine.every((s) => !/finali[sz]e/.test(s.events)))) return;
    for (const s of mine.length ? mine : [undefined]) hits.push(start(fn, s, bucket));
  };
  eachUnit(graph, /cloudEvent|cloud_event|onObjectFinalized|onFinalize|on_object_finalized/, true, (_, u) => {
    if (isPractice(u.file)) return;
    for (const c of callsTo(flow, u, /(?<![\w$.])(?:functions\.)?cloudEvent\s*(?:<[^()]{1,300}?>)?\(/g)) {
      const args = ev.args(c.args, still(u), c.at);
      add(handed(flow, u.file, args.get(1)), text(args.get(0)) ?? '');
    }
    if (!/firebase/.test(flow.text(u.file)) && u.lang === 'js') return;
    for (const c of callsTo(flow, u, /\bonObjectFinalized\s*(?:<[^()]{1,300}?>)?\(|\.\s*onFinalize\s*\(|@[\w.]*\b(?:on_object_finalized|cloud_event)\b\(?/g)) {
      const old = /onFinalize/.test(c.name);
      const before = old ? /\.\s*bucket\(\s*['"]([^'"]+)['"]\s*\)[\s\S]*$/.exec(u.text.slice(chainStart(u.text, c.at), c.at))?.[1] : undefined;
      const args = ev.args(/cloud_event/.test(c.name) ? '' : c.args, still(u), c.at);
      const first = args.get(0);
      const named = before ?? text(first instanceof Fields ? first.get('bucket') : first) ?? text(args.named('bucket'));
      if (u.lang === 'py') add(u, u.name ?? '', /cloud_event/.test(c.name) ? undefined : (named ?? DEFAULT_BUCKET));
      else add(handed(flow, u.file, args.get(1) ?? first), '', named ?? DEFAULT_BUCKET);
    }
  });
  // `exports.shrink = async (file, context) => …`: only the command that puts it online says what starts it.
  for (const s of all) for (const u of done.has(s.handler) || !/finali[sz]e/.test(s.events) ? [] : flow.units.filter((x) => x.name === s.handler && !x.owner && /storage/i.test(flow.text(x.file)))) hits.push(start(u, s));
  yield* hits;
}

function* azureStarts(graph: ProjectGraph, flow: Flow, ev: Evaluator): Generator<Start> {
  /** `photos/{name}.png` is the container and a pattern for the names in it. */
  const start = (fn: Lambda | Unit, path: string, connection: string, given: Value[]): Start | undefined => {
    const cut = path.indexOf('/');
    const container = cut < 0 ? path : path.slice(0, cut);
    const names = cut < 0 ? '{name}' : path.slice(cut + 1);
    if (!container || /\{/.test(container) || /%/.test(names)) return undefined;
    const keys = [...names.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    const shape = new RegExp(`^${names.split(/\{\w+\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.+)')}$`, 'i');
    const fill = (folder: string, kind: string) => names.replace(/\{\w+\}/g, (m, at: number) => (/\.$/.test(names.slice(0, at)) ? kind.slice(1) || 'jpg' : at + m.length === names.length ? `${folder}z9k${kind}` : 'z9k'));
    return {
      fn,
      given,
      known: (name) => (trail) => {
        const bound = /^context\.(?:triggerMetadata|bindingData)\.(\w+)$/.exec(trail)?.[1];
        if (trail === 'blob.name' || bound === 'blobTrigger') return `${container}/${name}`;
        if (bound) return shape.exec(name)?.[1 + keys.indexOf(bound)];
        return container === `%${settingIn(trail)}%` ? container : undefined;
      },
      samples: KINDS.flatMap((k) => [fill('', k), fill('q7x/', k)]),
      passes: (name) => shape.test(name),
      // The same name in another storage account is another place.
      isHere: (p) => text(p.container) === container && !!p.account && p.account.split('__')[0] === (connection || 'AzureWebJobsStorage').split('__')[0],
      copies: true,
      ...TEXTS.azure,
    };
  };
  const hits: Array<Start | undefined> = [];
  const [BLOB, CONTEXT] = [new Unknown('blob'), new Unknown('context')];
  const inPython = (u: Unit, name: string) => u.params.map((p) => (p.names[0]?.name === name ? BLOB : CONTEXT));
  eachUnit(graph, /\bstorageBlob\b|\bblob_trigger\b/, true, (_, u) => {
    if (isPractice(u.file)) return;
    for (const c of callsTo(flow, u, /\.\s*storageBlob\s*\(|@\w+\.blob_trigger\(/g)) {
      const args = ev.args(c.args, still(u), c.at);
      const options = args.get(1);
      const say = (name: string) => text(u.lang === 'py' ? args.named(name) : options instanceof Fields ? options.get(name) : undefined) ?? '';
      const fn = u.lang === 'py' ? u : options instanceof Fields ? handed(flow, u.file, options.get('handler')) : undefined;
      if (fn) hits.push(start(fn, say('path'), say('connection'), u.lang === 'py' ? inPython(u, say('arg_name')) : [BLOB, CONTEXT]));
    }
  });
  for (const file of graph.files.keys()) {
    if (!/(^|\/)function\.json$/.test(file) || isPractice(file)) continue;
    const on: Node | undefined = items(readJson(graph.read(file)), 'bindings').find((n) => str(n, 'type') === 'blobTrigger');
    const folder = file.slice(0, -'function.json'.length);
    const script = on && [...graph.files.keys()].find((f) => f.startsWith(folder) && /^(?:__init__\.py|index\.[cm]?[jt]s|function_app\.py)$/.test(f.slice(folder.length)));
    if (!script) continue;
    const entry = str(readJson(graph.read(file)), 'entryPoint') || 'main';
    const top = topOf(flow, script);
    const exported = top && /\bmodule\.exports\s*=\s*|\bexport\s+default\s+/.exec(top.text);
    const from = exported ? exported.index + exported[0].length : 0;
    const fn = flow.units.find((u) => u.file === script && (u.name === entry || u.name === 'default')) ?? (exported ? handed(flow, script, ev.value(readExpr(top.text, from, 'js'), still(top), from)) : undefined);
    if (fn) hits.push(start(fn, str(on, 'path'), str(get(on, 'connection')), fn instanceof Lambda || fn.lang === 'js' ? [CONTEXT, BLOB] : inPython(fn, str(on, 'name'))));
  }
  for (const h of hits) if (h) yield h;
}

// ---------------------------------------------------------------------------
// Where a function saves its results
// ---------------------------------------------------------------------------

interface Saved {
  f: Frame;
  at: number;
  line: number;
  name: string;
}

/** Does the code get here with this file? What nobody can know is weighed as in the other loops. */
function reached(ev: Evaluator, f: Frame, at: number, code: string): boolean {
  // `if (!photo.Body) return` is no mark that `Body: small` leaves behind.
  const written = code.replace(/\b(?:Body|Bucket|Key|ContentLength)['"]?\s*[:=]/g, ' ');
  for (const b of branches(f.u.text, at, f.u.lang)) {
    const v = ev.holds(b.cond, f, b.at);
    if (v === undefined ? ends(ev.flow, f.u, b.cond, b.inside, written) : v !== b.inside) return false;
  }
  return !inSwitch(f.u.text, at);
}

/** Every file that the function, or one it calls, saves in the place that starts it. */
function* savedBy(ev: Evaluator, start: Start, f: Frame, seen: Map<string, number>, depth = 0): Generator<Saved> {
  const { u } = f;
  for (const c of callsTo(ev.flow, u, SAVES_FILE)) {
    const name = c.name.replace(/^\.\s*/, '');
    if (!start.copies && /copy/i.test(name)) continue;
    const before = c.name.startsWith('.') ? u.text.slice(chainStart(u.text, c.at), c.at) : '';
    const place = savedAt(ev, f, name, before, c.args, c.at);
    const file = place && start.isHere(place) ? text(place.name) : undefined;
    if (file && reached(ev, f, c.at, c.args)) yield { f, at: c.at, line: c.line, name: file };
  }
  if (depth > 3) return;
  for (const m of u.text.matchAll(/(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\.\s*)*)([A-Za-z_$][\w$]*)\s*(?=\()|\.\s*(?:map|forEach)\(\s*([\w$]+)\s*\)/g)) {
    const name = m[2] ?? m[3]!;
    const callee = ev.flow.resolve(u.file, name, (m[1] ?? '').replace(/\s/g, '').replace(/\.$/, ''));
    // The same helper may save several things, but one that calls itself has an end here.
    const times = seen.get(`${callee?.file}:${callee?.line}`) ?? 0;
    if (!callee || callee === u || times > 3 || callee.text.length > 20_000) continue;
    seen.set(`${callee.file}:${callee.line}`, times + 1);
    const open = m.index + m[0].length;
    const code = m[2] ? readExpr(u.text, open, u.lang).slice(1, -1) : '';
    if (!reached(ev, f, m.index, code)) continue;
    const list = m[3] ? ev.value(u.text.slice(chainStart(u.text, m.index), m.index), f, m.index) : undefined;
    const args: Args = m[3] ? { get: (i) => (i ? undefined : list instanceof Unknown ? list : new Unknown()), named: () => undefined } : ev.args(code, f, m.index);
    yield* savedBy(ev, start, ev.enter(callee, args, f.known), seen, depth + 1);
  }
}

/** Follows the function with one file, then with its result. */
function loop(ev: Evaluator, start: Start): Saved | undefined {
  // Generated code, not written by hand. Each round would take too long.
  if ((start.fn instanceof Lambda ? start.fn.body : start.fn.text).length > 40_000) return undefined;
  const round = (name: string): Saved[] => {
    ev.restart();
    const f = ev.enter(start.fn, { ...NOTHING, get: (i) => start.given[i] }, start.known(name));
    if (start.fn instanceof Lambda) f.u = { ...f.u, line: ev.flow.line(start.fn.frame.u, Math.max(0, start.fn.frame.u.text.indexOf(start.fn.body))) };
    return [...savedBy(ev, start, f, new Map())].filter((s) => start.passes(s.name, name, ev));
  };
  for (const sample of start.samples)
    for (const first of round(sample)) {
      const again = round(first.name).find((s) => s.at === first.at && s.f.u.file === first.f.u.file);
      if (again && round(again.name).some((s) => s.at === first.at && s.f.u.file === first.f.u.file)) return first;
    }
  return undefined;
}

export function fileLoops(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  const flow = flowOf(graph);
  const ev = new Evaluator(graph, flow);
  const seen = new Set<string>();
  for (const starts of [awsStarts(graph, flow, sources(graph)), googleStarts(graph, flow, ev), azureStarts(graph, flow, ev)])
    for (const s of starts) {
      const hit = loop(ev, s);
      if (!hit || seen.has(`${hit.f.u.file}:${hit.line}`)) continue;
      seen.add(`${hit.f.u.file}:${hit.line}`);
      out.push(finding(rule, hit.f.u.file, hit.line, s.message, s.fix, s.severity));
    }
}

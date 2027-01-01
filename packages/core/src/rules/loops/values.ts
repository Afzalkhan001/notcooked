// The kinds of values that the evaluator beside this file works with, and what can be done with text, lists and paths.
// Three answers are possible everywhere: yes, no, and nobody can know.
import path from 'node:path';
import type { Unit } from '../taint.js';

/** A piece of a text that nobody can know from the files. */
export const HOLE = '\uFFFD';
/** The one bucket that a Firebase project starts with: `getStorage().bucket()`. */
export const DEFAULT_BUCKET = '(default)';

/** Something nobody can know from the files. */
export class Unknown {
  constructor(
    /** How the code gets to it: `record.s3.object`. */
    readonly trail = '',
    /** The settings a client for a storage account was made with. */
    readonly account = '',
  ) {}
}

/** A bucket or a container, or a file in one. */
export class Place {
  constructor(
    readonly container: Value,
    readonly name?: Value,
    readonly account = '',
  ) {}
}

/** An object. Its values are worked out when somebody asks for them. */
export class Fields {
  constructor(
    readonly get: (name: string) => Value | undefined,
    readonly keys: string[] = [],
  ) {}
}

/** `Path(key)` of Python. */
export class FilePath {
  constructor(readonly text: string) {}
}

/** A function written in place: `(key) => `small/${key}``. */
export class Lambda {
  constructor(
    readonly params: string[],
    readonly body: string,
    readonly frame: Frame,
    readonly at: number,
  ) {}
}

export type Value = string | number | boolean | null | Unknown | Place | Fields | FilePath | Lambda | RegExp | Value[];

/** A function while it runs for one file. */
export interface Frame {
  u: Unit;
  given: Map<string, Value>;
  /** What the event and the settings say: `event.Records.s3.object.key`, `process.env.BUCKET`. */
  known: (trail: string) => Value | undefined;
  /** The function around a function that is written in place. */
  outer?: { frame: Frame; at: number };
}

export const text = (v: Value | undefined): string | undefined => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : v instanceof FilePath ? v.text : undefined);

/** Undefined when nobody can know. */
export function truth(v: Value, python = false): boolean | undefined {
  if (v instanceof Unknown || v === HOLE) return undefined;
  if (Array.isArray(v)) return !python || v.length > 0;
  return v instanceof Object ? true : !!v;
}
export const answer = (b: boolean | undefined): Value => b ?? new Unknown();

/** Glues pieces together. What nobody knows becomes a hole. */
export function glue(parts: Value[]): Value {
  if (parts.every((p) => p instanceof Unknown)) return new Unknown();
  return parts.map((p) => text(p) ?? HOLE).join('');
}

function begins(s: string, start: string): boolean | undefined {
  for (let i = 0; i < start.length; i++) {
    if (s[i] === HOLE) return undefined;
    if (s[i] !== start[i]) return false;
  }
  return true;
}
const reversed = (s: string) => [...s].reverse().join('');
export const ending = (s: string, end: string): boolean | undefined => begins(reversed(s), reversed(end));
export const beginning = begins;
export const holds = (s: string, part: string): boolean | undefined => s.includes(part) || (s.includes(HOLE) ? undefined : false);

/** Is this one of several texts? Yes as soon as one fits, no only when none can. */
function anyOf(list: Value | undefined, test: (s: string) => boolean | undefined): Value {
  const all = (Array.isArray(list) ? list : [list]).map((x) => (typeof x === 'string' ? test(x) : undefined));
  return answer(all.includes(true) ? true : all.includes(undefined) ? undefined : false);
}

/** A pattern from the code runs on a short name only, and never one that can take for ever. */
const isHarmless = (re: RegExp) => re.source.length < 200 && !/\)(?:[+*]|\{\d)/.test(re.source);
export function pattern(source: string, flags = ''): RegExp | undefined {
  try {
    const re = new RegExp(source.replace(/\(\?P</g, '(?<'), flags.replace(/[^gimsu]/g, ''));
    return isHarmless(re) ? re : undefined;
  } catch {
    return undefined;
  }
}
export const matches = (re: RegExp, s: string): Value => (s.includes(HOLE) ? new Unknown() : new RegExp(re.source, re.flags.replace('g', '')).test(s));

/** What a method of a text gives. `get` hands over its arguments. */
export function ofText(s: string, method: string, get: (i: number) => Value | undefined, python: boolean): Value {
  const a = get(0);
  const b = get(1);
  const number = (v: Value | undefined, other: number) => (v === undefined ? other : typeof v === 'number' ? v : NaN);
  const cut = (from: number, to: number) => (Number.isNaN(from) || Number.isNaN(to) ? new Unknown() : s.slice(from, to));
  switch (method.toLowerCase().replace(/_/g, '')) {
    case 'startswith':
      return anyOf(a, (x) => begins(s, x));
    case 'endswith':
      return anyOf(a, (x) => ending(s, x));
    case 'includes':
      return anyOf(a, (x) => holds(s, x));
    case 'replace':
    case 'replaceall':
      if (typeof b !== 'string') return new Unknown();
      if (a instanceof RegExp) return s.replace(a, b);
      return typeof a !== 'string' ? new Unknown() : python || method.length > 7 ? s.split(a).join(b) : s.replace(a, () => b);
    case 'split':
      if (a instanceof RegExp) return s.split(a);
      if (typeof a !== 'string') return new Unknown();
      return python && typeof b === 'number' ? [...s.split(a).slice(0, b), ...(s.split(a).length > b ? [s.split(a).slice(b).join(a)] : [])] : s.split(a).slice(0, number(b, Infinity));
    case 'rsplit': {
      if (typeof a !== 'string') return new Unknown();
      const all = s.split(a);
      const keep = Math.max(0, all.length - number(b, Infinity));
      return keep > 0 ? [all.slice(0, keep).join(a), ...all.slice(keep)] : all;
    }
    case 'partition':
    case 'rpartition': {
      if (typeof a !== 'string') return new Unknown();
      const at = method.startsWith('r') ? s.lastIndexOf(a) : s.indexOf(a);
      if (at < 0) return method.startsWith('r') ? ['', '', s] : [s, '', ''];
      return [s.slice(0, at), a, s.slice(at + a.length)];
    }
    case 'slice':
      return cut(number(a, 0), number(b, s.length));
    case 'substring':
      return cut(Math.max(0, number(a, 0)), Math.max(0, number(b, s.length)));
    case 'substr':
      return cut(number(a, 0), number(b, Infinity) + number(a, 0));
    case 'indexof':
    case 'find':
      return typeof a === 'string' && holds(s, a) !== undefined ? s.indexOf(a) : new Unknown();
    case 'lastindexof':
    case 'rfind':
      return typeof a === 'string' && holds(s, a) !== undefined ? s.lastIndexOf(a) : new Unknown();
    case 'removeprefix':
      return typeof a === 'string' && s.startsWith(a) ? s.slice(a.length) : s;
    case 'removesuffix':
      return typeof a === 'string' && s.endsWith(a) ? s.slice(0, s.length - a.length) : s;
    case 'tolowercase':
    case 'lower':
      return s.toLowerCase();
    case 'touppercase':
    case 'upper':
      return s.toUpperCase();
    case 'strip':
    case 'trim':
    case 'tostring':
    case 'normalize':
      return typeof a === 'string' ? new Unknown() : s.trim();
    case 'concat':
      return glue([s, a ?? '', b ?? '']);
    case 'join':
      return Array.isArray(a) ? a.map((x) => text(x) ?? HOLE).join(s) : new Unknown();
    case 'format': {
      let n = 0;
      return s.replace(/\{(\d*)\}/g, (_, i: string) => text(get(i ? Number(i) : n++)) ?? HOLE);
    }
    case 'match':
      return a instanceof RegExp ? matches(a, s) : new Unknown();
    default:
      return new Unknown();
  }
}

/** What a method of a list gives. `call` runs a function that is written in place. */
export function ofList(list: Value[], method: string, get: (i: number) => Value | undefined, call: (fn: Lambda, item: Value) => Value): Value {
  const a = get(0);
  const number = (v: Value | undefined, other: number) => (typeof v === 'number' ? v : other);
  const each = (fn: Lambda) => list.map((x) => truth(call(fn, x)));
  switch (method) {
    case 'pop':
      return list.at(number(a, -1)) ?? new Unknown();
    case 'shift':
      return list[0] ?? new Unknown();
    case 'at':
      return list.at(number(a, 0)) ?? new Unknown();
    case 'join':
      return list.map((x) => text(x) ?? HOLE).join(a === undefined ? ',' : (text(a) ?? HOLE));
    case 'slice':
      return list.slice(number(a, 0), number(get(1), list.length));
    case 'concat':
      return list.concat(a ?? []);
    case 'reverse':
      return [...list].reverse();
    case 'includes':
    case 'has':
      return typeof a === 'string' ? anyOf(list, (x) => (a.includes(HOLE) ? undefined : x === a)) : new Unknown();
    case 'map':
      return a instanceof Lambda ? list.map((x) => call(a, x)) : new Unknown();
    case 'some':
      return a instanceof Lambda ? answer(each(a).includes(true) ? true : each(a).includes(undefined) ? undefined : false) : new Unknown();
    case 'every':
      return a instanceof Lambda ? answer(each(a).includes(false) ? false : each(a).includes(undefined) ? undefined : true) : new Unknown();
    case 'filter':
      // `.filter(Boolean)` takes out empty parts.
      return a instanceof Unknown && a.trail === 'Boolean' ? list.filter((x) => x !== '') : new Unknown();
    default:
      return new Unknown();
  }
}

/** `path` of Node and `os.path` of Python. Undefined when it is no function that works on names alone. */
export function ofPath(method: string, get: (i: number) => Value | undefined, python: boolean): Value | undefined {
  const p = text(get(0));
  const cut = (p ?? '').lastIndexOf('/');
  const base = (p ?? '').slice(cut + 1);
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot) : '';
  const dir = python ? (p ?? '').slice(0, Math.max(0, cut)) : path.posix.dirname(p ?? '');
  const only = (v: Value): Value => (p === undefined ? new Unknown() : v);
  switch (method) {
    case 'join': {
      const parts: string[] = [];
      for (let i = 0; i < 12 && get(i) !== undefined; i++) parts.push(text(get(i)) ?? HOLE);
      return python ? parts.reduce((all, x) => (x.startsWith('/') ? x : !all || all.endsWith('/') ? all + x : `${all}/${x}`)) : path.posix.join(...parts);
    }
    case 'dirname':
      return only(dir);
    case 'basename': {
      const end = text(get(1));
      return only(end && base.endsWith(end) ? base.slice(0, base.length - end.length) : base);
    }
    case 'extname':
      return only(ext);
    case 'splitext':
      return only([(p ?? '').slice(0, (p ?? '').length - ext.length), ext]);
    case 'split':
      return only([dir, base]);
    case 'parse':
      return only(new Fields((name) => ({ dir: cut < 0 ? '' : dir, base, ext, name: ext ? base.slice(0, dot) : base, root: '' })[name]));
    case 'format': {
      const o = get(0);
      if (!(o instanceof Fields)) return new Unknown();
      const whole = o.get('base') ?? glue([o.get('name') ?? '', o.get('ext') ?? '']);
      return glue([o.get('dir') ?? '', '/', whole]);
    }
    case 'normalize':
      return only(p ?? '');
    default:
      return undefined;
  }
}

/** What belongs to a `Path` of Python. */
export function ofFilePath(p: FilePath, name: string, arg?: Value): Value {
  const get = (i: number) => (i ? undefined : p.text);
  const part = (method: string) => text(ofPath(method, get, true)) ?? '';
  const ext = (ofPath('splitext', get, true) as string[])[1]!;
  const beside = (file: string) => new FilePath(part('dirname') ? `${part('dirname')}/${file}` : file);
  const given = arg === undefined ? HOLE : (text(arg) ?? HOLE);
  const stem = part('basename').slice(0, part('basename').length - ext.length);
  switch (name) {
    case 'name':
      return part('basename');
    case 'stem':
      return stem;
    case 'suffix':
      return ext;
    case 'parent':
      return new FilePath(part('dirname'));
    case 'parts':
      return p.text.split('/');
    case 'with_name':
      return beside(given);
    case 'with_stem':
      return beside(given + ext);
    case 'with_suffix':
      return beside(stem + given);
    case 'joinpath':
      return new FilePath(p.text ? `${p.text}/${given}` : given);
    case 'as_posix':
      return p.text;
    default:
      return new Unknown();
  }
}

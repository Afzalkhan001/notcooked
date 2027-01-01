// Was this value checked before it is used, and what can still be in it? The check can be a list, a pattern, a schema,
// a validator, or a function of the project that does one of these.
import { insideParens, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { closing, readExpr } from './expressions.js';
import { patternIn, patternLimit, schemaLimit, type Limit } from './patterns.js';
import type { Flow, Unit } from './taint.js';

const esc = (s: string) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');
const ORDER: Limit[] = ['weak', 'text', 'random', 'fixed'];
const best = (a: Limit | undefined, b: Limit | undefined) => (!a || (b && ORDER.indexOf(b) > ORDER.indexOf(a)) ? b : a);

/** Validators of well-known libraries, and what is left after them. */
const VALIDATORS: Array<[RegExp, Limit]> = [
  [/(?:(?:is|validate|assert)_?(?:UUID|Uuid|uuid|GUID|Guid|ULID|Ulid|Cuid|NanoId|MongoId|ObjectId)\w*|uuidValidate|UUID|ObjectId\s*\.\s*isValid)/, 'random'],
  [/(?:isIn|isInt|isNumeric|isBoolean)/, 'fixed'],
  [/(?:isDate|isISO8601|isAlphanumeric|isAlpha|isHexadecimal|isSlug|strptime|fromisoformat)/, 'text'],
];
const ASKS = /^(?:is|has|in|assert|check|valid|ensure|verify|require|must|guard|matches|known|allowed|accepts)/i;
/** `daySchema.parse(day)`. */
const PARSES = /^(?:parse|safeParse|parseAsync|safeParseAsync|validate|validateSync|validateAsync|attempt)$/;

/** What a check in this function, or in a helper that it asks, leaves of a value. Undefined when nothing looks at it. */
export function limitOf(graph: ProjectGraph, flow: Flow, u: Unit, expr: string, depth = 0): Limit | undefined {
  const value = expr.trim();
  const e = esc(value);
  const t = u.text;
  if (!value || value.length > 300) return undefined;
  if (new RegExp(`\\.(?:includes|has|hasOwn)\\((?:[\\w$.]+\\s*,\\s*)?\\s*(?:String\\()?${e}\\b`).test(t)) return 'fixed';
  if (new RegExp(`(?<![.\\w$])${e}\\s+(?:not\\s+)?in\\s+(?!${e})[\\w(\\[{]`).test(t) && !new RegExp(`\\bfor\\s+${e}\\s+in\\b`).test(t)) return 'fixed';
  if (new RegExp(`\\bif\\s+${e}\\s+(?:not\\s+)?in\\b`).test(t)) return 'fixed';
  let found: Limit | undefined;
  for (const p of patternsFor(flow, u, value)) found = best(found, p.source === undefined ? 'weak' : patternLimit(p.source, p.whole));
  // A pattern that was written for this value says more than a field of the same name in some schema.
  if (found) return found;
  const field = /(?:^|[.\s])([\w$]+)$/.exec(value)?.[1];
  if (field) found = best(fieldLimit(graph, flow, u, field), paramLimit(flow, u, field));
  if (found) return found;
  for (const [name, limit] of VALIDATORS) if (new RegExp(`(?<![\\w$])${name.source}\\s*\\(\\s*(?:String\\()?${e}\\b`).test(t)) return limit;
  return depth > 2 ? undefined : askedHelper(graph, flow, u, value, depth) ?? madeByHelper(graph, flow, u, value, depth);
}

/** The patterns a value is tested against. `source` is undefined when the pattern itself was not found. */
export function patternsFor(flow: Flow, u: Pick<Unit, 'file' | 'lang' | 'text'>, value: string): Array<{ source?: string; whole: boolean; at: number }> {
  const e = esc(value);
  const out: Array<{ source?: string; whole: boolean; at: number }> = [];
  const constant = (name: string) => patternIn(flow.constant(u.file, name) ?? '');
  if (!/test|exec|match/.test(u.text)) return out;
  if (u.lang === 'js') {
    for (const m of u.text.matchAll(new RegExp(`\\.\\s*(?:test|exec)\\(\\s*(?:String\\()?${e}\\b`, 'g'))) {
      const before = u.text.slice(Math.max(0, m.index - 400), m.index);
      const literal = /(?<![\w$)\]])\/((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+)\/[a-z]*$/.exec(before);
      const name = /([A-Za-z_$][\w$]*)$/.exec(before)?.[1];
      out.push({ source: literal?.[1] ?? (name && constant(name)), whole: false, at: m.index - (literal?.[0].length ?? name?.length ?? 0) });
    }
    for (const m of u.text.matchAll(new RegExp(`(?<![.\\w$])${e}\\s*\\??\\.\\s*match\\(\\s*`, 'g'))) {
      const arg = readExpr(u.text, m.index + m[0].length, 'js').trim();
      out.push({ source: patternIn(arg) ?? (/^[\w$]+$/.test(arg) ? constant(arg) : undefined), whole: false, at: m.index });
    }
    return out;
  }
  for (const m of u.text.matchAll(/(?<![\w])((?:\w+\s*\.\s*)*)(fullmatch|match)\s*\(/g)) {
    const args = splitArgs(insideParens(u.text, m.index + m[0].length - 1)).map((a) => a.trim());
    const owner = m[1]!.replace(/[\s.]+$/, '');
    const direct = owner === 're' || owner === '' || owner === 'regex';
    const given = args[direct ? 1 : 0] ?? '';
    if (!new RegExp(`^(?:str\\()?${e}\\b`).test(given)) continue;
    const pattern = direct ? /^([rR]?)(["'])([\s\S]*)\2$/.exec(args[0]!) : null;
    const source = pattern ? (pattern[1] ? pattern[3]! : pattern[3]!.replace(/\\\\/g, '\\')) : constant(direct ? args[0]! : owner);
    // re.match starts at the beginning by itself.
    out.push({ source: source === undefined || m[2] === 'fullmatch' ? source : `^${source.replace(/^\^/, '')}`, whole: m[2] === 'fullmatch', at: m.index });
  }
  return out;
}

const fields = new WeakMap<ProjectGraph, Map<string, Limit | null>>();

/** `sort: z.enum([...])`, `limit: int`: the schema lets only harmless values through. */
function fieldLimit(graph: ProjectGraph, flow: Flow, u: Unit, field: string): Limit | undefined {
  let known = fields.get(graph);
  if (!known) fields.set(graph, (known = new Map()));
  const key = `${u.file}|${field}`;
  const had = known.get(key);
  if (had !== undefined) return had ?? undefined;
  const files = new Set([u.file, ...(graph.files.get(u.file)?.facts.imports ?? []).flatMap((i) => graph.resolve(u.file, i).target ?? [])].filter((f) => graph.files.has(f)));
  let out: Limit | undefined;
  for (const file of files) {
    const text = flow.text(file);
    if (!text.includes(field)) continue;
    if (u.lang === 'py') {
      if (new RegExp(`^\\s+${esc(field)}\\s*:\\s*(?:Optional\\[)?(?:int|float|bool|Literal\\[|UUID|date|datetime|Decimal|con(?:int|decimal|float)\\b)`, 'm').test(text)) out = 'fixed';
      else for (const m of text.matchAll(new RegExp(`^\\s+${esc(field)}\\s*:\\s*`, 'gm'))) out = best(out, schemaLimit(readExpr(text, m.index + m[0].length, 'py'), (n) => flow.constant(file, n)));
    } else {
      // Objects like `{ type: 'string', pattern: '…' }` check something only where a library reads them.
      const objects = /fastify|\bajv\b|json-?schema/i.test(text);
      for (const m of text.matchAll(new RegExp(`(?<![\\w$.])['"]?${esc(field)}['"]?\\s*[:=](?![=>])\\s*(?=[A-Za-z{])`, 'g'))) {
        const at = m.index + m[0].length;
        if (text[at] === '{' && !objects) continue;
        out = best(out, schemaLimit(text[at] === '{' ? text.slice(at, closing(text, at) + 1) : readExpr(text, at, 'js'), (n) => flow.constant(file, n)));
      }
    }
  }
  known.set(key, out ?? null);
  return out;
}

/** express-validator on the route, `param('day').isISO8601()`, and `day: Annotated[str, Path(pattern=…)]` in FastAPI. */
function paramLimit(flow: Flow, u: Unit, field: string): Limit | undefined {
  if (u.lang === 'py') {
    const type = u.params.find((p) => p.names[0]?.name === field)?.type;
    return type ? typeLimit(flow, u.file, type) : undefined;
  }
  if (!u.route || !u.text.includes(field)) return undefined;
  const chain = new RegExp(`\\b(?:param|query|body|check)\\(\\s*['"]${esc(field)}['"][^()]*\\)((?:\\s*\\.\\s*\\w+\\((?:[^()]|\\([^()]*\\))*\\))+)`).exec(u.text)?.[1];
  if (!chain) return undefined;
  const pattern = /\.\s*matches\(\s*(\/[^\n]+)/.exec(chain)?.[1];
  return VALIDATORS.find(([name]) => new RegExp(`\\.\\s*${name.source}\\(`).test(chain))?.[1] ?? (pattern ? patternLimit(patternIn(pattern) ?? '') : undefined);
}

/** What the type of a FastAPI parameter checks. */
export function typeLimit(flow: Flow, file: string, type: string): Limit | undefined {
  return /pattern|regex/.test(type) ? schemaLimit(type.replace(/^str\s*=\s*/, ''), (n) => flow.constant(file, n)) : undefined;
}

/** `if (!isMonth(month)) return`, `assertDay(day)`: the answer is in the helper. */
function askedHelper(graph: ProjectGraph, flow: Flow, u: Unit, value: string, depth: number): Limit | undefined {
  if (!/^[\w$.]+$/.test(value)) return undefined;
  for (const m of u.text.matchAll(new RegExp(`(?<![\\w$])((?:[A-Za-z_$][\\w$]*\\.)*)([A-Za-z_$][\\w$]*)\\(\\s*(?:[\\w$.]+\\s*,\\s*)?${esc(value)}\\s*[,)]`, 'g'))) {
    if (!ASKS.test(m[2]!)) continue;
    const helper = flow.resolve(u.file, m[2]!, m[1]!.replace(/\.$/, ''));
    if (!helper || helper === u) continue;
    const args = splitArgs(insideParens(u.text, m.index + m[0].indexOf('('))).map((a) => a.trim());
    const name = helper.params.filter((p) => !/^(?:self|cls)$/.test(p.names[0]?.name ?? ''))[args.indexOf(value)]?.names[0]?.name;
    const limit = name && limitOf(graph, flow, helper, name, depth + 1);
    if (limit) return limit;
  }
  return undefined;
}

/** `const text = readText(req.body)`, and the helper returns `{ code: codeText }` after it checked codeText. */
function madeByHelper(graph: ProjectGraph, flow: Flow, u: Unit, value: string, depth: number): Limit | undefined {
  const [, base, field] = /^([\w$]+)\??\.([\w$]+)$/.exec(value) ?? [];
  if (!base || !field) return undefined;
  for (const a of flow.assignsOf(u)) {
    if (a.destructured || !a.names.includes(base)) continue;
    const call = /(?:^|[?:]\s*)(?:await\s+)?((?:[\w$]+\.)*)([\w$]+)\s*\(/.exec(a.rhs);
    const helper = call && flow.resolve(u.file, call[2]!, call[1]!.replace(/\.$/, ''));
    if (!helper || helper === u) continue;
    for (const r of helper.text.matchAll(new RegExp(`\\breturn\\s*\\{[^{}]*?(?<![\\w$.])${esc(field)}\\s*(?::\\s*([\\w$.]+))?\\s*[,}]`, 'g'))) {
      const limit = limitOf(graph, flow, helper, r[1] ?? field, depth + 1);
      if (limit) return limit;
    }
  }
  return undefined;
}

/** The value of `daySchema.parse(day)` and `z.coerce.number().parse(id)`, when the schema is for one value. */
export function parsedLimit(flow: Flow, file: string, callee: string, args: string): Limit | undefined {
  const parts = callee.split('.');
  if (!PARSES.test(parts.pop() ?? '')) return undefined;
  const constant = (name: string) => flow.constant(file, name);
  // valibot and Joi take the schema as an argument: v.parse(daySchema, day), Joi.attempt(day, daySchema)
  const names = /^(?:v|valibot|Joi|joi)$/.test(parts.join('.')) ? splitArgs(args).map((a) => a.trim()) : [parts.join('.')];
  for (const name of names) {
    const schema = /^[A-Za-z_$][\w$]*$/.test(name) ? constant(name) : undefined;
    const limit = schema && schemaLimit(schema, constant);
    if (limit) return limit;
  }
  return undefined;
}

const ABSENT = String.raw`(?:!+\s*[\w$.?]+(?:\(\))?|[\w$][\w$.?!]*(?:\(\))?\s*={2,3}\s*(?:null|undefined|''|""|0)|typeof\s+[\w$.?]+\s*!==?\s*['"]\w+['"]|[\w$][\w$.?!]*\.length\s*(?:===?|[<>]=?)\s*\d+)`;
const JS_ABSENT = new RegExp(String.raw`\bif\s*\((\s*${ABSENT}(?:\s*(?:\|\||&&)\s*${ABSENT}){0,5}\s*)\)\s*\{?\s*throw\b`, 'g');
const PY_ABSENT = /\bif\s+((?:not\s+[\w.]+(?:\(\))?|[\w.]+\s+is\s+None|[\w.]+\s*==\s*(?:""|''|None)|len\([\w.]+\)\s*[=<>]=?\s*\d+|\s+(?:or|and)\s+){1,9})\s*:\s*(?:raise|abort)\b/g;
/** An exception because something before it failed: the value did not get this far. */
const JS_FAILED = /\bcatch\b\s*(?:\([^()]*\))?\s*\{[^{}]{0,300}/g;
const PY_FAILED = /\bexcept\b[^\n:]*:[ \t]*(?:\n[^\n]*){0,3}/g;

/** The text of a function without the checks that only ask whether there is a value at all. `theirs`: a name that holds one. */
export function withoutEmptyGuards(text: string, lang: 'js' | 'py', theirs: (name: string) => boolean): string {
  if (!/\b(?:throw|raise|abort)\b/.test(text)) return text;
  const drop = (m: string, condition: string) => ([...condition.replace(/(["'])\w*\1/g, '').matchAll(/(?<![\w$.?])(?!(?:typeof|null|undefined|not|is|None|or|and|len)\b)[A-Za-z_$][\w$]*(?:[?!]?\.(?!length\b)[\w$]+)*/g)].every((n) => theirs(n[0])) ? '' : m);
  const out = text.replace(lang === 'js' ? JS_ABSENT : PY_ABSENT, drop);
  return out.replace(lang === 'js' ? JS_FAILED : PY_FAILED, (m) => m.replace(/\b(?:throw|raise|abort)\b/g, ''));
}

const INLINE =/(?<![.\w$])(?:z|yup|Yup|Joi|joi)\s*\.\s*(?=\w)/g;

/** `z.coerce.number().parse(req.query.id)` written in place becomes `_`: nothing of the visitor's text is left. */
export function withoutParsed(flow: Flow, file: string, expr: string): string {
  if (!/arse|alidate/.test(expr) || !/(?<![.\w$])(?:z|yup|Yup|Joi|joi)\s*\./.test(expr)) return expr;
  let out = '';
  let from = 0;
  for (const m of expr.matchAll(INLINE)) {
    if (m.index < from) continue;
    let i = m.index + m[0].length;
    for (;;) {
      const step = /^\s*\.?\s*([\w$]+)\s*/.exec(expr.slice(i, i + 200));
      if (!step) break;
      const open = i + step[0].length;
      const end = expr[open] === '(' ? closing(expr, open) + 1 : open;
      if (end > open && PARSES.test(step[1]!)) {
        if (schemaLimit(expr.slice(m.index, i), (n) => flow.constant(file, n))) {
          out += `${expr.slice(from, m.index)}_`;
          from = end;
        }
        break;
      }
      i = end;
    }
  }
  return out + expr.slice(from);
}

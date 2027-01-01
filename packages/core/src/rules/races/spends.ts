// Finds every place where money, stock or a counter is written: as a new number that the code worked out, or as a step that
// the database takes by itself (`credits = credits - 1`).
import { splitArgs } from '../../code.js';
import { chain } from '../branches.js';
import { closing, literals, readExpr, withoutStrings } from '../expressions.js';
import { callsTo, inString } from '../injection.js';
import { dotted } from '../loops/guards.js';
import { callersOf, columns } from '../stored.js';
import type { Flow, Unit } from '../taint.js';

export const WORDS = {
  money: 'credits?|balance|wallet|funds|coins',
  stock: 'stock|inventory|seats?|spots|slots|tickets|quantity|qty',
  /** These have other meanings too. They count when the function checks that something is left. */
  vague: 'points|tokens|quota|allowance|uses|remaining|available|free|trials?|generations|(?<=[a-z]_)left',
  /** These go up. Without a limit beside them they are only statistics. */
  counted: 'uses|used|redeemed|redemptions|claimed|sold|booked|taken|enrolled|attendees',
};
export const snake = (name: string): string => name.replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase();
export const isIn = (words: string, name: string): boolean => new RegExp(`(?:^|_)(?:${words})(?:_|$)`).test(snake(name));
export const ANY = Object.values(WORDS).join('|');

/** Written to a database. A game that calls `saveGame(player)` keeps its coins on one computer. */
const SAVES = {
  js: /\b(?:await|return|yield|void)\s+(?:[\w$]+\s*\??\.\s*)*(?:save(?!Game|State|Progress)\w*|commit|flush|persist\w*)\s*\(|(?<!\b(?:this|ctx|context))\.save\(\s*\)/,
  py: /\.\s*(?:save|save_all|commit|flush|bulk_update)\s*\(|\bawait\s+save_(?!game|state|progress)\w+\(/,
};
/** DynamoDB hands these over as texts: `UpdateExpression: 'SET credits = :c'`. */
const textOf = (name: string, args: string) => new RegExp(`\\b${name}['"]?\\s*[:=]\\s*[fr]?(['"\`])([\\s\\S]*?)\\1`).exec(args)?.[2] ?? '';

interface Change {
  down: boolean;
  /** What the new number starts from: `user.credits`. Empty for a step of the database. */
  from: string;
  /** The function that worked the number out, when that is another one, and where it hands it over. */
  by?: { unit: Unit; at: number; value: string };
}

export interface Spend extends Change {
  field: string;
  at: number;
  /** Everything that decides which rows change, without the new values. */
  filter: string;
  /** The text of the change, to tell a shop’s stock from a cart. */
  about: string;
  value: string;
  saved?: boolean;
}

/** `user.credits - cost`, `(data?.credits ?? 0) - 1`, `Number(u.balance) + x`, `new Decimal(u.balance).minus(x)`, or a variable that holds one. */
function change(flow: Flow, u: Unit, expr: string, depth = 0): Change | undefined {
  const e = dotted(expr.trim().replace(/^\{\s*\$?set\s*:\s*/, ''));
  if (/^[\w$]+$/.test(e)) {
    if (new RegExp(`(?<![.\\w$])${e.replace(/\$/g, '\\$')}\\s*-=`).test(u.text)) return { down: true, from: e };
    const set = flow.assignsOf(u).filter((a) => a.names.includes(e) && !a.append).at(-1);
    return set && !set.destructured && depth < 3 ? change(flow, u, set.rhs, depth + 1) : undefined;
  }
  const m = /([A-Za-z_$][\w$]*(?:\s*[?!]*\.\s*(?!minus\b|sub\b|subtract\b|plus\b|add\b)[\w$]+|\(\s*\)|!)*)\s*(?:(?:\?\?|\|\||\bor\b)\s*[\d.]+)?[\s)]*(?:([-+])(?![-+=>])\s*[\w$(.]|\.\s*(minus|sub|subtract|plus|add)\()/.exec(withoutStrings(e, u.lang));
  return m ? { down: m[2] === '-' || /^(?:minus|sub)/.test(m[3] ?? ''), from: m[1]!.replace(/[\s?!]|\(\)/g, '') } : undefined;
}

/**
 * The database does the sum itself: `{ decrement: cost }`, `FieldValue.increment(-1)`, `F("credits") - cost`,
 * `User.credits - cost`, sql`${users.credits} - 1`, `() => 'credits - 1'`. Undefined when it does not.
 */
function step(field: string, value: string): Change | undefined {
  const v = value.trim();
  const sign =
    /^\{\s*["']?(increment|decrement)["']?\s*:/.exec(v)?.[1] ??
    (/^(?:[\w$]+\.)*[iI]ncrement\(/.test(v) ? (/^[^(]*\(\s*-/.test(v) ? '-' : '+') : undefined) ??
    /^\(*(?:models\.)?F\(\s*["']\w+["']\s*\)\s*([-+])/.exec(v)?.[1] ??
    new RegExp(`^\\(*(?:[A-Z]\\w*|\\w+\\.c)\\.${field}\\s*([-+])`).exec(v)?.[1] ??
    /^sql\b(?:<[^<>]*>)?`[^`]*?\}\s*([-+])/.exec(v)?.[1] ??
    /^sql\b(?:<[^<>]*>)?`[^`]*?\b\w+["']?\s+([-+])\s/.exec(v)?.[1] ??
    /^(?:(?:[\w$]+\.)*(?:raw|literal)\(|\(\)\s*=>)\s*["'`][^"'`]*?[\w?"]\s*([-+])/.exec(v)?.[1] ??
    /\beb\(\s*["'][\w.]+["']\s*,\s*["']([-+])["']/.exec(v)?.[1];
  return sign ? { down: sign === '-' || sign === 'decrement', from: '' } : undefined;
}

const PLAIN = /^[\w$]+$/;
/** The number comes in as an argument, so the callers have worked it out: `setCredits(id, user.credits - cost)`. */
function* handedOver(flow: Flow, u: Unit, value: string): Generator<Change> {
  const place = PLAIN.test(value.trim()) && !flow.assignsOf(u).some((a) => a.names.includes(value.trim())) ? u.params.findIndex((p) => p.names.length === 1 && p.names[0]!.name === value.trim()) : -1;
  if (place < 0) return;
  for (const c of callersOf(flow, u)) {
    const named = new RegExp(`^${value.trim().replace(/\$/g, '\\$')}\\s*=(?!=)\\s*`);
    const given = c.args.find((a) => named.test(a))?.replace(named, '') ?? c.args[place - (/^(?:self|cls)$/.test(u.params[0]?.names[0]?.name ?? '') ? 1 : 0)];
    const made = given && change(flow, c.unit, given);
    const at = made ? callAt(c.unit, u.name!, given) : -1;
    if (made && at >= 0) yield { ...made, by: { unit: c.unit, at, value: given } };
  }
}
/** Where a function calls another one, with this among the arguments. */
export function callAt(u: Unit, name: string, given = ''): number {
  for (const m of u.text.matchAll(new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}\\s*(?:<[^<>()]*>)?\\(`, 'g'))) {
    const open = m.index + m[0].length - 1;
    if (!/\b(?:def|function)\s+$/.test(u.text.slice(Math.max(0, m.index - 12), m.index)) && u.text.slice(open, closing(u.text, open)).includes(given)) return m.index;
  }
  return -1;
}

function* changes(flow: Flow, u: Unit, field: string, value: string): Generator<Change> {
  const own = step(field, value) ?? change(flow, u, value);
  if (own) yield own;
  else yield* handedOver(flow, u, value);
}

const UPDATE = /(?:\.\s*|(?<![\w$.]))(?:update\w*|upsert|set|setDoc|put|put_item|PutCommand|PutItemCommand|hset|values|patch|findByIdAndUpdate|findOneAndUpdate|find_one_and_update)\s*(?:<[^()]*?>)?\(/gi;

/** Every place where such a number is written back. */
export function* spends(flow: Flow, u: Unit): Generator<Spend> {
  const { text, lang } = u;
  for (const c of callsTo(flow, u, UPDATE)) {
    const parts = splitArgs(c.args);
    const [before, after] = chain(text, c.at, c.end);
    // Also not `res.headers.set('X-RateLimit-Remaining', …)`, nor `set({ credits })`, which changes what a page shows.
    if (/insert|create|headers|cookies?\b|searchparams/i.test(before) || (/^(?:set|update)$/.test(c.name) && /^\s*(?:\{|\(|[\w$]+\s*=>)/.test(c.args))) continue;
    yield* inDynamo(flow, u, c.at, text.slice(c.at, c.end), c.args);
    for (const [i, part] of parts.entries()) {
      const cols = [...columns(part, lang, c.at)].flatMap((x) => (x.field === 'Item' || x.field === '$inc' || /^\s*\{\s*update\s*:/.test(x.value) ? [...columns(x.value, lang, c.at)].map((y) => (x.field === '$inc' ? { ...y, value: `increment(${y.value})` } : y)) : [x]));
      // `kv.set(`credits:${id}`, credits - 1)`
      const key = i === 1 && !cols.length ? literals(parts[0]!, lang)[0]?.parts.join(' ').split(/[^A-Za-z]+/).find((n) => isIn(ANY, n)) : undefined;
      if (key) cols.push({ field: key, value: part, at: c.at });
      for (const w of cols) {
        for (const by of isIn(ANY, w.field) ? changes(flow, u, w.field, w.value) : []) {
          // The table may have the same name as the column, so only the conditions count.
          const filter = [/\.\s*(?:where|filter\w*|match|eq)\([\s\S]*/.exec(before)?.[0] ?? '', after, ...cols.filter((x) => /^where$/i.test(x.field)).map((x) => x.value), ...parts.filter((_, n) => n !== i && !key), textOf('ConditionExpression', c.args)].join(' ');
          yield { ...by, field: w.field, value: w.value, at: c.at + /^\.?\s*/.exec(text.slice(c.at))![0].length + Math.max(0, text.slice(c.at, c.end).indexOf(w.value)), filter, about: `${before} ${c.name} ${by.from}` };
        }
      }
    }
  }
  // `knex('users').where({ id }).decrement('credits', cost)`, `user.decrement('credits', { by: cost })`, `User.increment({ uses: 1 }, { where })`
  for (const c of callsTo(flow, u, /\.\s*(?:increment|decrement)\s*\(/g)) {
    const [before, after] = chain(text, c.at, c.end);
    const names = [...literals(c.args, lang).map((l) => l.parts.join('')), ...[...columns(c.args, lang, 0)].map((x) => x.field)];
    const field = names.find((n) => /^\w+$/.test(n) && isIn(ANY, n));
    if (field) yield { down: /decrement/.test(c.name) || /,\s*-/.test(c.args), from: '', field, value: c.args, at: c.at + /^\.\s*/.exec(text.slice(c.at))![0].length, filter: `${/\.\s*\w*[wW]here\([\s\S]*/.exec(before)?.[0] ?? ''} ${after} ${c.args.replace(new RegExp(`(["'])${field}\\1|\\b${field}\\s*:`), '')}`, about: before };
  }
  const saves = SAVES[lang];
  if (saves.test(text))
    for (const m of text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*(?:\.[\w$]+)*)\s*\.\s*([A-Za-z_]\w*)\s*([-+]?=)(?![=>])\s*/g)) {
      if (!isIn(ANY, m[2]!) || inString(text, m.index) || !saves.test(text.slice(m.index))) continue;
      const value = readExpr(text, m.index + m[0].length, lang);
      const by = m[3] === '=' ? (step(m[2]!, value) ?? change(flow, u, value)) : { down: m[3] === '-=', from: `${m[1]}.${m[2]}` };
      if (by) yield { ...by, field: m[2]!, value, at: m.index, filter: '', about: m[1]!, saved: true };
    }
  yield* inSql(flow, u);
}

/** `UpdateExpression: 'SET credits = :left'`, and its steps: `'SET credits = credits - :cost'`, `'ADD uses :one'`. */
function* inDynamo(flow: Flow, u: Unit, at: number, call: string, args: string): Generator<Spend> {
  const expression = textOf('UpdateExpression', args);
  if (!expression) return;
  const given = (name: string) => {
    const k = new RegExp(`['"]${name}['"]\\s*:\\s*`).exec(args);
    return k ? splitArgs(readExpr(args, k.index + k[0].length, u.lang))[0]! : '';
  };
  const fieldOf = (name: string) => (name.startsWith('#') ? given(name).replace(/\W/g, '') : name);
  // Names in a condition stand for columns too: `#c >= :cost`.
  const condition = textOf('ConditionExpression', args).replace(/#\w+/g, fieldOf);
  const spend = (by: Change, field: string, value: string, mark: string): Spend => ({ ...by, field, value, at: at + Math.max(0, call.indexOf(mark)), filter: condition, about: args });
  for (const m of expression.matchAll(/(#?\w+)\s*=\s*(?:if_not_exists\(\s*)?(#?\w+)[^-+,]{0,40}?([-+])\s*:\w+/g)) if (m[1] === m[2] && isIn(ANY, fieldOf(m[1]!))) yield spend({ down: m[3] === '-', from: '' }, fieldOf(m[1]!), m[0], expression);
  for (const m of expression.matchAll(/\bADD\s+(#?\w+)\s+(:\w+)/g)) if (isIn(ANY, fieldOf(m[1]!))) yield spend({ down: /^\s*-/.test(given(m[2]!)), from: '' }, fieldOf(m[1]!), m[0], expression);
  for (const m of expression.matchAll(/(#?\w+)\s*=\s*(:\w+)/g)) {
    const value = given(m[2]!);
    for (const by of isIn(ANY, fieldOf(m[1]!)) ? changes(flow, u, fieldOf(m[1]!), value) : []) yield spend(by, fieldOf(m[1]!), value, value);
  }
}

function* inSql(flow: Flow, u: Unit): Generator<Spend> {
  const { text } = u;
  for (const m of text.matchAll(/\bupdate\s+(["`\w.]+)(?:\s+(?:as\s+)?(?!set\b)\w+)?\s+set\s+([^;]{0,500}?)\bwhere\b/gi)) {
    const rest = text.slice(m.index + m[0].length, m.index + m[0].length + 500);
    const quote = /["'`]{1,3}/.exec(rest);
    const filter = rest.slice(0, quote?.index ?? 300);
    const from = m.index + m[0].indexOf(m[2]!);
    for (const f of m[2]!.matchAll(/(\w+)["`]?\s*=\s*(?:(?:greatest|least|max|min|coalesce|ifnull)\s*\(\s*(?:\d+\s*,\s*)?)?(?:["`]?\w+["`]?\.)?["`]?\1["`]?(?:\s*,\s*\d+\s*\))?\s*([-+])/gi)) if (isIn(ANY, f[1]!)) yield { down: f[2] === '-', from: '', field: f[1]!, value: f[0], at: from + f.index, filter, about: m[1]! };
    for (const f of m[2]!.matchAll(/(\w+)["`]?\s*=\s*(\$?\{|\$\d+|\?|%s|%\(\w+\)s|[:@]\w+)/g)) {
      if (!isIn(ANY, f[1]!)) continue;
      const at = from + f.index;
      const brace = at + f[0].length - 1;
      // The values stand in the text itself, or in a list after it.
      const list = /\{$/.test(f[2]!) ? [text.slice(brace + 1, closing(text, brace))] : quote ? splitArgs(rest.slice(quote.index + quote[0].length).replace(/^[\s,)]*(?:\.\s*\w+\s*)?[[({]?/, '').split(/[\])}]\s*[;)\n]/)[0]!) : [];
      for (const value of list) for (const by of changes(flow, u, f[1]!, value.replace(/^\s*["']?\w+["']?\s*:/, ''))) yield { ...by, field: f[1]!, value, at, filter, about: m[1]! };
    }
  }
}

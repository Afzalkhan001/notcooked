// Does an expression give another value each time it runs? `uuid4()`, `Date.now() + WEEK`, or `newCode()` of the project itself.
import { insideParens } from '../code.js';
import { readExpr, withoutStrings } from './expressions.js';
import { expanded } from './injection.js';
import type { Flow, Unit } from './taint.js';

export interface Fresh {
  /** The call that makes the value, as it can be shown. */
  text: string;
  /** An id, a code or a token. Otherwise a date or time. */
  id: boolean;
  /** A time in the future, such as the end of a link. */
  later: boolean;
}

type Lang = Unit['lang'];

const IDS: Record<Lang, RegExp> = {
  py: /(?<![\w.])(?:(?:uuid\.)?uuid[1-8]\s*\(\s*\)|(?:secrets\.)?token_(?:hex|urlsafe|bytes)\s*\(|secrets\.(?:choice|randbelow|randbits)\s*\(|random\.(?:choices?|randint|random|randrange|sample|getrandbits|uniform)\s*\(|os\.urandom\s*\(|(?:crypto\.)?get_random_string\s*\(|nanoid\.generate\s*\(|generate\s*\(\s*size\s*=|(?:cuid|ulid|nanoid|ULID|ObjectId|shortuuid\.uuid|shortuuid\.random)\s*\(\s*\))/,
  js: /\brandomUUID\s*\(\s*\)|\b(?:randomBytes|randomInt|getRandomValues)\s*\(|(?<![\w$.])(?:uuid(?:v[1-7])?|uuid\.v[1-7]|v4|v7|cuid2?|createId|ulid|ObjectId|generateId)\s*\(\s*\d*\s*\)|(?<![\w$.])nanoid\s*\(|\bnew\s+(?:mongoose\.)?(?:Types\.)?ObjectId\s*\(\s*\)|(?<![\w$.])Math\.random\s*\(\s*\)/,
};
const TIMES: Record<Lang, RegExp> = {
  py: /(?<![\w.])(?:(?:datetime\.|dt\.)?datetime\.(?:utcnow|now|today)|(?:datetime\.|dt\.)?date\.today|(?:timezone|dt|pendulum|arrow)\.(?:utc)?now|timezone\.local(?:date|time)|time\.time(?:_ns)?|utcnow)\s*\(/,
  js: /(?<![\w$.])(?:Date\.now|DateTime\.(?:now|utc|local)|Timestamp\.now|(?:dayjs|moment)(?:\.utc)?)\s*\(\s*\)|\bnew\s+Date\s*\(\s*\)|(?<![\w$.])Temporal\.Now\.\w+\s*\(/,
};
/** The value is a function: it runs later, each time again. */
const FUNCTION = /^\(*\s*(?:async\b|function\b|lambda\b|(?:\([^()]*\)|[\w$]+)\s*(?::[^=()]+)?=>)/;
/** One object for everybody, such as `client=Client(trace=uuid4())`, is often what people want. Forms and plain types are values. */
const OBJECT = /(?<![\w$])(?!(?:Query|Body|Form|Header|Cookie|Path|Param|Field|Date|DateTime|Decimal|String|Number|BigInt|Array|Math)\b)[A-Z][\w$]*\s*\([^()]*$/;
const SETTING = /\bprocess\.env\b|\bos\.environ\b|\bgetenv\b|lru_cache|@(?:functools\.)?cache\b|\bmemo/;

export function fresh(value: string, flow: Flow, file: string, lang: Lang, depth = 0): Fresh | undefined {
  if (value.length > 4000) return undefined;
  const bare = withoutStrings(value.trim(), lang);
  // `Array.from({ length: 6 }, () => pick())` runs its function at once. Everywhere else a function runs later.
  if (!depth && /=>|\bfunction\b|\blambda\b/.test(bare) && !/^Array\s*(?:\.\s*from)?\s*\(/.test(bare)) return undefined;
  /** A text with the time in it is used as an id: `INV-${Date.now()}`. A year alone is not. */
  const text = /^\[|_S_\s*[+%]|\+\s*_S_/.test(bare) && !/getFullYear|\.year\b/.test(bare);
  const later = !text && /\+|\badd\w*\s*\(|\bplus\s*\(|\.\s*shift\s*\(/.test(bare);
  for (const id of [true, false]) {
    const m = (id ? IDS : TIMES)[lang].exec(bare);
    if (!m) continue;
    if (OBJECT.test(bare.slice(0, m.index))) return undefined;
    const shown = m[0].trimEnd().endsWith('(') ? `${m[0]}${insideParens(bare, m.index + m[0].length - 1)})` : m[0];
    return { text: shown.replace(/_S_/g, '…').replace(/\s+/g, ' '), id: id || text, later: later && !id };
  }
  if (depth > 2) return undefined;
  for (const m of bare.matchAll(/(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\.\s*)*)([A-Za-z_$][\w$]*)\s*\(/g)) {
    const maker = flow.resolve(file, m[2]!, m[1]!.replace(/\s/g, '').slice(0, -1));
    const made = maker && makes(flow, maker, depth + 1);
    if (!made || OBJECT.test(bare.slice(0, m.index))) continue;
    return { text: `${m[2]}(${/^\s*\)/.test(bare.slice(m.index + m[0].length)) ? '' : '…'})`, id: made.id || text, later: !made.id && (made.later || later) };
  }
  return undefined;
}

const known = new WeakMap<Unit, Fresh | null>();

/** What a function of the project hands back, when that differs from call to call. */
function makes(flow: Flow, u: Unit, depth: number): Fresh | undefined {
  const before = known.get(u);
  if (before !== undefined) return before ?? undefined;
  known.set(u, null); // a function that calls itself
  if (!u.name || u.route || u.text.length > 6000 || SETTING.test(u.text)) return undefined;
  const returned = [...u.text.matchAll(/\breturn\b[ \t]*(?=\S)/g)].map((m) => readExpr(u.text, m.index + m[0].length, u.lang));
  const arrow = u.lang === 'js' ? /=>\s*(?!\{)(?=\S)/.exec(u.text) : null;
  if (!returned.length && arrow) returned.push(readExpr(u.text, arrow.index + arrow[0].length, 'js'));
  for (const r of returned) {
    if (FUNCTION.test(r.trim())) continue;
    const found = fresh(expanded(flow, u, r), flow, u.file, u.lang, depth);
    if (!found) continue;
    known.set(u, found);
    return found;
  }
  return undefined;
}

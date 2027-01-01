// What a check lets through, read from the check itself: a regular expression, or the schema of zod, valibot, yup, Joi,
// TypeBox, a JSON schema or pydantic. `fixed`: one of a few values, or a number. `random`: an id that nobody can guess.
// `text`: only letters, digits and a few harmless signs. `weak`: something is checked, but not enough to say that.
export type Limit = 'fixed' | 'random' | 'text' | 'weak';

/** Signs that mean nothing in a path, a query or a command. */
const HARMLESS = /^[\w.:,~@+=-]$/;

interface Read {
  at: number;
  /** How many characters of an id it asks for. */
  random: number;
  special: boolean;
  /** `a|b` outside brackets: then ^ and $ belong to one side only. */
  either: boolean;
}

function readPart(src: string, from: number, depth = 0): Read {
  let random = 0;
  let least = Infinity;
  let special = depth > 20;
  let either = false;
  let i = from;
  while (i < src.length && src[i] !== ')' && depth <= 20) {
    const c = src[i]!;
    let own = 0;
    let idLike = true;
    if (c === '|') {
      least = Math.min(least, random);
      random = 0;
      either = true;
      i++;
      continue;
    }
    if (c === '(') {
      const lead = /^\((?:\?(?:[:=!]|<[=!]|P?<\w+>))?/.exec(src.slice(i, i + 60))![0];
      const inner = readPart(src, i + lead.length, depth + 1);
      if (!/[=!]$/.test(lead)) {
        own = inner.random;
        special ||= inner.special;
      }
      i = inner.at + 1;
    } else if (c === '[') {
      let end = i + 1;
      while (end < src.length && src[end] !== ']') end += src[end] === '\\' ? 2 : 1;
      const inside = src.slice(i + 1, end);
      special ||= inside.startsWith('^') || [...inside.replace(/\\[wd]/g, '').replace(/\\([^sSWDnrt])/g, '$1')].some((x) => !HARMLESS.test(x));
      own = 1;
      idLike = /^(?:0-9|\\d|a-f|A-F)+$/.test(inside);
      i = end + 1;
    } else if (c === '\\') {
      const e = src[i + 1] ?? '';
      if (/[dw]/.test(e)) own = 1;
      special ||= !/[wdbB]/.test(e) && (/[a-z]/i.test(e) || !HARMLESS.test(e));
      idLike = e === 'd';
      i += 2;
    } else {
      // A dot is any character here.
      special ||= c === '.' || (c !== '^' && c !== '$' && !HARMLESS.test(c));
      i++;
    }
    const times = /^(?:\{(\d+)(,\d*)?\}|[*+?])\??/.exec(src.slice(i, i + 16));
    if (times) i += times[0].length;
    // `\w{16,}` is a long word, `\w{21}` is an id.
    random += times ? (times[1] && (idLike || !times[2]) ? own * Number(times[1]) : 0) : own;
  }
  return { at: i, random: Math.min(least, random), special, either };
}

/** `whole`: the function that uses the pattern compares the whole text, like Python's fullmatch. */
export function patternLimit(source: string, whole = false): Limit {
  const all = whole || (/^\^/.test(source) && /(?<!\\)(?:\\\\)*\$$/.test(source));
  if (!all || source.length > 400) return 'weak';
  const read = readPart(source, 0);
  if (read.special || (read.either && !whole) || read.at < source.length) return 'weak';
  return read.random >= 16 ? 'random' : 'text';
}

/** Addresses that lead away from a site, and look a little like a path. */
const AWAY = ['//a.co', '//a.co/b', '/\\a.co', '\\\\a.co', 'https://a.co', 'http://a.co', 'https:a.co', 'javascript:a'];

/** Does this pattern keep an address on the own site? `denies`: it finds the addresses that only look like a path. */
export function redirectLimit(source: string, whole: boolean): 'stays' | 'denies' | undefined {
  let re: RegExp;
  const js = source.replace(/\(\?P</g, '(?<').replace(/\\A/g, '^').replace(/\\Z/g, '$');
  if (js.length > 300) return undefined;
  try {
    re = new RegExp(whole ? `^(?:${js})$` : js, 'i');
  } catch {
    return undefined;
  }
  // `/^\/.*\.html$/` wants a certain ending, and an address that leads away can have it too.
  const last = (whole ? /(?:\\[^\w\s]|(?<!\\)[\w/;-])+(?=\)*\$?$)/ : /(?:\\[^\w\s]|(?<!\\)[\w/;-])+(?=\)*\$$)/).exec(js)?.[0].replace(/\\/g, '') ?? '';
  const found = AWAY.filter((a) => re.test(a + last));
  if (!found.length) {
    // `^data:` finds none of them either, and is no list of places to go to.
    const path = /^\^?(?:\((?:\?:)?)*(?:\\?\/|\(\?[=!])/.test(js) && (whole || js.startsWith('^'));
    const host = /^\^https\??:\\?\/\\?\/(?:\((?:\?:)?[\w\\.|-]+\)\??|[\w-]|\\\.)+(?:\\?\/|\((?:\?:)?\\?\/)/.test(js);
    return path || host || patternLimit(source, whole) !== 'weak' ? 'stays' : undefined;
  }
  return re.test('//a.co') && re.test('/\\a.co') && !re.test('/a') ? 'denies' : undefined;
}

const ROOT = /^(?:(?:z|v|yup|Yup|Joi|joi)\s*\.\s*(?:coerce\s*\.\s*)?|(?:t|Type)\s*\.\s*(?=[A-Z]))/;
const FIXED = /^(?:enum|nativeEnum|literal|number|int(?:32|64)?|float(?:32|64)?|boolean|date|bigint|picklist|Enum|Integer|Number|Boolean|Literal|stringbool)\b/;
/** More than one value, or one of several kinds: a check in there says nothing about the whole. */
const COMPOSED = /\.\s*(?:object|strictObject|looseObject|array|record|union|map|set|tuple|Object|Array|Record|Union|alternatives|or)\s*\(/;
const RANDOM = /\.\s*(?:uuid(?:v\d)?|guid|cuid2?|ulid|nanoid|ksuid|objectId)\s*\(|\bformat\s*:\s*['"]uuid['"]/;
const PLAIN = /\.\s*(?:date(?:time)?|time|isoDate(?:Time)?|isoTimestamp|alphanum|hex|base64url)\s*\(|\bformat\s*:\s*['"](?:date|date-time|time)['"]/;
/** Also `.refine((sort) => COLUMNS.includes(sort))`. */
const LISTED = /\.\s*(?:oneOf|valid|equal)\s*\(|\.\s*refine\s*\(\s*\(?\s*(\w+)[^()=]{0,40}\)?\s*=>\s*[\w$.]+\.\s*(?:includes|has)\s*\(\s*\1\b/;
const PATTERN = /\b(?:regex|matches|pattern)\s*[(:=]\s*(?:\(\s*)?(?:\/((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+)\/|[rR]?(['"])((?:\\.|(?!\2)[^\\\n])*)\2|([A-Za-z_$][\w$]*))/g;

/** What a schema for one value lets through. `constant` finds the text that a name stands for. */
export function schemaLimit(schema: string, constant: (name: string) => string | undefined): Limit | undefined {
  const s = schema.trim().slice(0, 2000);
  const root = ROOT.exec(s);
  const kind = root ? s.slice(root[0].length) : '';
  if (root && COMPOSED.test(`.${kind}`)) return undefined;
  if (root && FIXED.test(kind)) return 'fixed';
  if (root && LISTED.test(s)) return 'fixed';
  if (root && RANDOM.test(s)) return 'random';
  if (!root && !/^(?:\{|Annotated\[|Optional\[|str\b|constr\b|Query\b|Path\b|Field\b)/.test(s)) return undefined;
  if (/^\{/.test(s) && !/^\{[^{}]*\btype\s*:\s*['"]/.test(s)) return undefined;
  if (/^\{[^{}]*(?:\btype\s*:\s*['"](?:integer|number|boolean)['"]|\benum\s*:)/.test(s)) return 'fixed';
  if (RANDOM.test(s)) return 'random';
  if (PLAIN.test(s)) return 'text';
  for (const m of s.matchAll(PATTERN)) {
    const source = m[1] ?? m[3]?.replace(/\\\\/g, '\\') ?? patternIn(constant(m[4]!) ?? '');
    if (source === undefined) continue;
    const limit = patternLimit(source);
    if (limit !== 'weak') return limit;
  }
  return undefined;
}

/** The source of the pattern in `/…/i`, `new RegExp('…')` or `re.compile(r"…")`. */
export function patternIn(text: string): string | undefined {
  const t = text.trim();
  const js = /^\/((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+)\//.exec(t)?.[1];
  if (js) return js;
  const made = /^(?:new\s+RegExp|RegExp|re\s*\.\s*compile)\s*\(\s*([rR]?)(["'])((?:\\.|(?!\2)[^\\\n])*)\2/.exec(t);
  return made ? (made[1] ? made[3] : made[3]!.replace(/\\\\/g, '\\')) : undefined;
}

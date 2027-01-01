// frozen-default: an id, token or time that is worked out once, when the file loads, and then given to every new record.
// It works in every local test, because each restart makes a new one.
import { insideParens, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import type { Finding } from '../types.js';
import { isTestFile } from '../util.js';
import { readExpr } from './expressions.js';
import { fresh, type Fresh } from './freshvalue.js';
import { constantsOf, frozenConstants, type Constant } from './frozenconstants.js';
import { callsTo, eachUnit, inString } from './injection.js';
import { finding, type Rule } from './rule.js';
import { flowOf, type Flow, type Unit } from './taint.js';

/** Run once by a developer, so one value for the whole run is right. */
const ONE_RUN = /(^|\/)(?:scripts?|migrations?|alembic|seeds?|seeders?|tools|bench|fixtures|factories|examples?)\/|(^|\/)(?:seed|migrate|manage|conftest|factories)\.\w+$/;

/** Libraries where `default` is the value of a field nobody filled in. */
const SCHEMAS = /\b(?:mongoose|typegoose|sequelize|drizzle-orm|typeorm|mikro-orm|zod|valibot|yup|convex|joi|superstruct|typebox|dynamoose|dynamodb-toolbox|objection|fastify)\b|\bz\s*\.\s*(?:object|string|date|coerce)\b/;
const MAKES = /uuid|token_|random|nanoid|cuid|ulid|ObjectId|createId|generateId|now\s*\(|\bDate\s*\(|today|time\.time|moment|dayjs|utcnow|ULID|\bdefault\w*\s*[=:(]|\bdef\s+\w+\s*\([^)]*=[^)]*\(|(?:new|make|create|gen\w*|next)_?\w*(?:id|code|token|ref|number|key|expiry)\w*\s*\(/i;
const DEFAULT = /^\s*(?:default|insert_default|onupdate|load_default|dump_default|missing)\s*=(?!=)/;

/**
 * `const shape = z.object({ … () => … })` counts as a function for the parser, because there is one in it.
 * Its own fields are still worked out when the file loads.
 */
const LOADS = /^\s*(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*(?::[^=\n]+)?=\s*(?!async\b|function\b|\([^()]*\)\s*(?::[^=\n]+)?=>|[\w$]+\s*=>|<)/;

/** Is this place inside `() => …`, `function () { … }` or a method, whose code runs later? */
function runsLater(text: string, at: number): boolean {
  // One entry for each open bracket around the place: does a function stand in front of it?
  const later = [false];
  let quote = '';
  let before = '';
  for (let i = 0; i < at; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '=' && text[i + 1] === '>') later[later.length - 1] = true;
    else if (c === ',' || c === ';') later[later.length - 1] = false;
    else if (c === '(' || c === '[' || c === '{') later.push(c === '{' && before === ')');
    else if ((c === ')' || c === ']' || c === '}') && later.length > 1) later.pop();
    if (!/\s/.test(c)) before = c;
  }
  return later.includes(true);
}

const message = (what: string, f: Fresh, when = 'when the file loads') =>
  `${what} ${f.id ? `the same \`${f.text}\` until the server restarts, because it` : `${f.later ? 'a time counted from the moment' : 'the time'} the server started, because \`${f.text}\``} runs once, ${when}.`;

export const frozenDefault: Rule = {
  id: 'frozen-default',
  family: 'slop',
  severity: 'high',
  title: 'Id or time that is made once and used for every record',
  description: 'A default like `default=uuid4()` or `default: Date.now()` runs once when the server starts, so every new record gets the same id or time.',
  run({ graph }) {
    const out: Finding[] = [];
    const say = (flow: Flow, u: Unit, offset: number, text: string, fix: string, f: Fresh) => {
      const line = flow.line(u, offset);
      if (!out.some((o) => o.file === u.file && o.line === line)) out.push(finding(this, u.file, line, text, fix, f.id ? 'high' : 'medium'));
    };
    const models = pythonModels(graph);

    eachUnit(graph, MAKES, true, (flow, u) => {
      if (isTestFile(u.file) || ONE_RUN.test(u.file)) return;
      const py = u.lang === 'py';
      const made = (value: string) => fresh(value, flow, u.file, u.lang);
      // Parameters of a Python function are worked out once, when it is defined. In JavaScript they are made for every call.
      if (py && u.name) {
        const open = u.text.indexOf('(', u.text.search(/\bdef\s/));
        if (open < 0) return;
        let from = open + 1;
        for (const p of splitArgs(insideParens(u.text, open))) {
          const m = /^\s*(\w+)\s*(?::[^=]+)?=\s*([\s\S]+)$/.exec(p);
          const f = m ? made(m[2]!) : undefined;
          if (m && f) say(flow, u, from + p.search(/\S/), message(`\`${m[1]}\` is always`, f, 'when the function is defined'), `Write \`${m[1]}=None\`, and in the function \`if ${m[1]} is None: ${m[1]} = ${f.text}\`.`, f);
          from += p.length + 1;
        }
        return;
      }
      // Everything else counts only outside functions: inside one, it runs every time.
      if (u.route || u.action || (u.name && (py || u.owner || !LOADS.test(u.text)))) return;
      const constants = constantsOf(u);
      if (py) pythonFields(flow, u, models, made, (offset, text, fix, f) => say(flow, u, offset, text, fix, f));
      else schemaDefaults(flow, u, constants, made, (offset, text, fix, f) => say(flow, u, offset, text, fix, f));
      frozenConstants(graph, flow, u, constants, (offset, text, fix, f) => say(flow, u, offset, text, fix, f));
    });
    return out;
  },
};

type Made = (value: string) => Fresh | undefined;
type Say = (offset: number, text: string, fix: string, f: Fresh) => void;

/** Columns and fields of SQLAlchemy, Django, Pydantic, marshmallow and dataclasses. */
function pythonFields(flow: Flow, u: Unit, models: Models, made: Made, say: Say): void {
  for (const c of callsTo(flow, u, /(?<![\w.])(?:\w+\.)*(?:Column|mapped_column|\w*Field)\s*\(|(?<![\w.])(?:fields|attrs?)\.\w+\s*\(/g)) {
    if (models.settingsAt(u.file, c.line)) continue;
    const args = splitArgs(c.args);
    const arg = args.find((a) => DEFAULT.test(a)) ?? (/Field$/.test(c.name) && !/\bmodels?\.|serializers?\.|forms\./.test(c.name) ? args[0] : undefined);
    const f = arg ? made(arg.replace(DEFAULT, '')) : undefined;
    if (!arg || !f) continue;
    const pydantic = /(?:^|\.)Field$/.test(c.name);
    say(c.at + Math.max(0, u.text.slice(c.at, c.end).indexOf(arg)) + arg.search(/\S/), message('Every new record gets', f), pydantic ? `Write \`default_factory=lambda: ${f.text}\`.` : `Pass the function and do not call it: \`default=lambda: ${f.text}\`.`, f);
  }
  for (const m of u.text.matchAll(/^([ \t]+)(\w+)\s*:\s*[^=\n]+=[ \t]*(.+)$/gm)) {
    // `field(default=…)` of a dataclass. The other ones are read above.
    const call = /^(?:\w+\.)*(\w+)\s*\(/.exec(m[3]!);
    if (call && /^(?:Column|mapped_column|\w*Field)$/.test(call[1]!)) continue;
    const value = call?.[1] === 'field' ? splitArgs(insideParens(m[3]!, call[0].length - 1)).find((a) => DEFAULT.test(a))?.replace(DEFAULT, '') : m[3];
    const f = value ? made(value) : undefined;
    const line = flow.line(u, m.index);
    if (!f || !models.fieldAt(u.file, line)) continue;
    say(m.index + m[1]!.length, message(`In \`${m[2]}\`, every new object gets`, f), `Write \`${m[2]}: … = ${models.dataclassAt(u.file, line) ? 'field' : 'Field'}(default_factory=lambda: ${f.text})\`.`, f);
  }
}

/** `default: Date.now()`, `.default(randomUUID())`, `v.optional(v.string(), nanoid())` and the end of a session cookie. */
function schemaDefaults(flow: Flow, u: Unit, constants: Constant[], made: Made, say: Say): void {
  for (const c of callsTo(flow, u, /(?<![\w$.])(?:session|cookieSession|expressSession)\s*\(/g)) {
    const m = /\bexpires\s*:\s*/.exec(c.args);
    const f = m ? made(readExpr(c.args, m.index + m[0].length, 'js')) : undefined;
    if (m && f) say(c.end - 1 - c.args.length + m.index, `Every session ends at the same moment, because \`${f.text}\` runs once, when the file loads. After that moment nobody can stay signed in until the server restarts.`, 'Use `maxAge` with a number of milliseconds. It is counted again for each session.', f);
  }
  const text = flow.text(u.file);
  if (!SCHEMAS.test(text)) return;
  for (const m of u.text.matchAll(/(?<![\w$.])default(?:Value)?\s*:\s*|\.\s*(?:default|prefault)\s*\(|(?<![\w$.])(?:v\s*\.\s*(?:optional|nullish|nullable|fallback)|defaulted)\s*\(/g)) {
    if (inString(u.text, m.index)) continue;
    const call = m[0].endsWith('(');
    const args = call ? insideParens(u.text, m.index + m[0].length - 1) : '';
    const second = call && !m[0].trim().startsWith('.');
    const value = second ? splitArgs(args)[1] : call ? args : readExpr(u.text, m.index + m[0].length, 'js');
    const f = value ? made(value) : undefined;
    if (!value || !f || (call && isSetting(text, constants, m.index)) || runsLater(u.text, m.index)) continue;
    const whole = value.trim();
    const shown = whole.length > 70 || /["'`\n]/.test(whole) ? f.text : whole;
    const fix = second ? `Pass a function as the default: \`() => ${shown}\`.` : call && /drizzle-orm/.test(text) ? `Write \`.$defaultFn(() => ${shown})\`.` : `Pass a function: \`${call ? `.default(() => ${shown})` : `${m[0].trim()} () => ${shown}`}\`.`;
    say(m.index, message('Every new record gets', f), fix, f);
  }
}

const ENVIRONMENT = /\bprocess\.env\b|\bcreateEnv\b|import\.meta\.env/;
/** One value for each process is the point of a setting: the schema that reads the environment. */
function isSetting(text: string, constants: Constant[], at: number): boolean {
  if (!ENVIRONMENT.test(text)) return false;
  const around = constants.find((c) => c.from <= at && at < c.from + c.value.length);
  return !around || /env|config|settings/i.test(around.name) || ENVIRONMENT.test(around.value) || new RegExp(`(?<![\\w$.])${around.name.replace(/\$/g, '\\$')}\\s*\\.\\s*(?:safeParse|parse)(?:Async)?\\s*\\(\\s*(?:process|import\\.meta)\\.env`).test(text);
}

interface Models {
  /** Inside a class whose fields are defaults of a model. */
  fieldAt(file: string, line: number): boolean;
  dataclassAt(file: string, line: number): boolean;
  settingsAt(file: string, line: number): boolean;
}

/** Which Python classes are models, which are settings, and where they stand. */
function pythonModels(graph: ProjectGraph): Models {
  const classes: Array<{ file: string; name: string; line: number; endLine: number; bases: string[]; dataclass: boolean }> = [];
  for (const [file, f] of graph.files) {
    if (f.lang !== 'py') continue;
    const lines = flowOf(graph).linesOf(file);
    for (const s of f.facts.symbols) {
      if (s.kind !== 'class') continue;
      const from = lines.findIndex((l, i) => i >= s.line - 1 && /^\s*class\s/.test(l));
      const head = lines.slice(from, from + 6).join('\n');
      const open = head.indexOf('(');
      const named = open >= 0 && open < (head.indexOf(':') + 1 || Infinity);
      const above = lines.slice(Math.max(0, from - 5), from).join('\n');
      classes.push({ file, name: s.name, line: from + 1, endLine: s.endLine, bases: named ? splitArgs(insideParens(head, open)).map((b) => b.trim().split('.').pop()!) : [], dataclass: /^@(?:\w+\.)*(?:dataclass|define|attrs|s)\b[^\n]*(?:\n@[^\n]*)*\s*$/m.test(above) });
    }
  }
  const below = (roots: RegExp): Set<string> => {
    const names = new Set<string>();
    for (let grew = true; grew; ) {
      grew = false;
      for (const c of classes) {
        if (names.has(c.name) || !c.bases.some((b) => roots.test(b) || names.has(b))) continue;
        names.add(c.name);
        grew = true;
      }
    }
    return names;
  };
  const model = below(/^(?:BaseModel|SQLModel|RootModel|Document)$/);
  const settings = below(/Settings$|^BaseConfig$/);
  const around = (file: string, line: number) => classes.filter((c) => c.file === file && c.line < line && c.endLine >= line).at(-1);
  return {
    fieldAt: (file, line) => {
      const c = around(file, line);
      return !!c && !settings.has(c.name) && !/(?:Settings|Config)$/.test(c.name) && (c.dataclass || model.has(c.name));
    },
    dataclassAt: (file, line) => !!around(file, line)?.dataclass,
    settingsAt: (file, line) => {
      const c = around(file, line);
      return !!c && (settings.has(c.name) || /(?:Settings|Config)$/.test(c.name));
    },
  };
}

// Reading code.
import { insideParens } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { isTestFile, isTestPath } from '../../util.js';
import { closing, literals, readExpr } from '../expressions.js';
import { flowOf, type Unit } from '../taint.js';

export type Lang = 'js' | 'py';
export const esc = (s: string) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');
export const langOf = (graph: ProjectGraph, file: string): Lang => (graph.files.get(file)?.lang === 'py' ? 'py' : 'js');
export const indentOf = (s: string) => /^\s*/.exec(s)![0].length;

// ---------------------------------------------------------------------------
// Reading code
// ---------------------------------------------------------------------------

/** The text with the inside of every string blanked, so that only code is left. Offsets stay the same. */
export function codeOnly(text: string, lang: Lang): string {
  let out = '';
  let last = 0;
  for (const l of literals(text, lang)) {
    const open = l.start + text.slice(l.start, l.end).search(/["'`]/);
    out += text.slice(last, open + 1) + '_'.repeat(Math.max(0, l.end - open - 2));
    last = Math.max(open + 1, l.end - 1);
  }
  return out + text.slice(last);
}

const bare = new WeakMap<Unit, string>();
export function codeOf(u: Unit): string {
  let t = bare.get(u);
  if (t === undefined) bare.set(u, (t = codeOnly(u.text, u.lang)));
  return t;
}

/** Where an operator stands outside brackets and strings. `op` is sticky. */
export function tops(text: string, lang: Lang, op: RegExp): number[] {
  const code = codeOnly(text, lang);
  const out: number[] = [];
  let depth = 0;
  for (let i = 0; i < code.length; i++) {
    const c = code[i]!;
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (!depth) {
      op.lastIndex = i;
      if (!op.test(code)) continue;
      out.push(i);
      i = op.lastIndex - 1;
    }
  }
  return out;
}

/** The brackets a place sits in, from the inside out, with the code in front of each. */
export function* around(code: string, at: number): Generator<{ open: number; head: string }> {
  let depth = 0;
  for (let i = at - 1, steps = 0; i >= 0 && steps < 6000; i--, steps++) {
    const c = code[i]!;
    if (c === ')' || c === ']' || c === '}') depth++;
    else if ((c === '(' || c === '[' || c === '{') && depth-- === 0) {
      depth = 0;
      yield { open: i, head: code.slice(Math.max(0, i - 140), i) };
    }
  }
}

interface If {
  condAt: number;
  cond: string;
  body: string;
}

/** Every `if` in a piece of code, with what it does when the condition holds. */
export function ifs(text: string, lang: Lang): If[] {
  const out: If[] = [];
  if (lang === 'py') {
    for (const m of text.matchAll(/^([ \t]*)(?:el)?if\b([^\n]*?):[ \t]*(?:\n((?:\1[ \t]+[^\n]*(?:\n|$)|[ \t]*\n)+)|([^\n]+))/gm)) out.push({ condAt: m.index + m[0].indexOf('if') + 2, cond: m[2]!, body: m[3] ?? m[4] ?? '' });
    return out;
  }
  for (const m of codeOnly(text, lang).matchAll(/(?<![\w$.])if\s*\(/g)) {
    const condAt = m.index + m[0].length;
    const cond = insideParens(text, condAt - 1);
    const from = condAt + cond.length + 1;
    const at = from + indentOf(text.slice(from, from + 200));
    out.push({ condAt, cond, body: text[at] === '{' ? text.slice(at + 1, closing(text, at)) : readExpr(text, at, 'js') });
  }
  return out;
}

/** The conditions a line sits under, from the inside out. `not`: it is in the `else` part. */
export function* conditions(lines: string[], line: number, lang: Lang): Generator<{ cond: string; not: boolean }> {
  const condAt = (i: number): string | undefined => {
    const m = /^(\s*(?:\}\s*)?(?:else\s+)?(?:el)?if\b)/.exec(lines[i] ?? '');
    if (!m) return undefined;
    if (lang === 'py') return /^(.*?):/.exec(lines[i]!.slice(m[0].length))?.[1] ?? lines[i]!.slice(m[0].length);
    const text = lines.slice(i, i + 8).join('\n');
    return insideParens(text, text.indexOf('(', m[0].length - 1));
  };
  const own = condAt(line - 1);
  if (own !== undefined) yield { cond: own, not: false };
  let indent = indentOf(lines[line - 1] ?? '');
  for (let i = line - 2; i >= 0 && indent > 0; i--) {
    const s = lines[i]!;
    if (!s.trim() || indentOf(s) >= indent) continue;
    indent = indentOf(s);
    const cond = condAt(i);
    if (cond !== undefined) yield { cond, not: false };
    else if (/^\s*(?:\}\s*)?else\b|^\s*\)/.test(s)) {
      let j = i - 1;
      while (j >= 0 && (!lines[j]!.trim() || indentOf(lines[j]!) > indent || (indentOf(lines[j]!) === indent && condAt(j) === undefined))) j--;
      const before = j >= 0 && indentOf(lines[j]!) === indent ? condAt(j) : undefined;
      if (before !== undefined) yield { cond: before, not: /\belse\b/.test(s) };
    }
  }
}

// ---------------------------------------------------------------------------
// What does not count: development, tests, and variables the app insists on
// ---------------------------------------------------------------------------

export const MODE =
  /\b(?:NODE|VERCEL|APP|FLASK|DJANGO|RAILS|PYTHON|FASTAPI|DEPLOY)_ENV\b|\bENVIRONMENT\b|__DEV__|import\.meta\.env\.(?:DEV|PROD|MODE)|\bis_?(?:dev|prod|local|test)\w*|\b(?:DEBUG|TESTING|VITEST|JEST_WORKER_ID|CI|LOCAL)\b|\b(?:config|settings|app|env)\.(?:env|environment|debug|mode)\b|['"](?:production|prod|development|dev|staging)['"]|\bNEXT_PHASE\b|\b(?:STAGING|PREVIEW)\b|\bSKIP_ENV_VALIDATION\b|\b\w*EMULATOR\w*/i;
const PROD = /(?<!!)={2,3}\s*['"]prod|['"]prod\w*['"]\s*={2,3}|(?<!!\s*(?:[\w$]+\.)*)\bis_?prod/i;
const DEV = /(?<!!)={2,3}\s*['"](?:dev|test|local)|['"](?:dev|test|local)\w*['"]\s*={2,3}|(?<!(?:!|\bnot\b)\s*(?:[\w$]+\.)*)\b(?:is_?(?:dev|local|test)|__DEV__|DEBUG)/i;
/** Examples, developer scripts and settings for development never reach visitors. */
const NOT_SHIPPED =
  /(^|\/)(?:scripts?|examples?|demos?|docs?|samples?|stories|\.?storybook|bench|benchmarks?|tools|playground|mocks?|stubs?|__mocks__)\/|(^|\/)(?:mock|fake)[\w.-]*\.\w+$|(^|[/._-])(?:dev|develop|development|test|testing|tests|ci|example|sample|mock|e2e|stories)(?=[/._-]|$)|(?:settings|config|env|compose)[\w./-]*[._/-]local(?=[._/-]|$)|local[._-]?settings/i;
export const STOPS = /\bthrow\b|\bprocess\.(?:exit|abort)\b|\braise\b|\bsys\.exit\b|\bos\._exit\b|(?<![.\w])(?:exit|abort|fail|die|panic)\w*\(/;

export const shipped = (file: string) => !isTestFile(file) && !isTestPath(file) && !NOT_SHIPPED.test(file);

/** Does this line run only during development or tests? `also`: other conditions that count, such as a switch for demos. */
export function onlyInDev(graph: ProjectGraph, file: string, line: number, also?: RegExp): boolean {
  const flow = flowOf(graph);
  const lang = langOf(graph, file);
  const lines = flow.linesOf(file);
  for (const { cond, not } of conditions(lines, line, lang)) if (also?.test(cond) || (MODE.test(cond) && !(not ? DEV : PROD).test(cond))) return true;
  // isDev && seedAdmin()
  const first = /^(.*?)(?:&&|\band\b)/.exec(lines[line - 1] ?? '')?.[1];
  if (first && (also?.test(first) || (MODE.test(first) && !PROD.test(first)))) return true;
  // class DevelopmentConfig(Config):
  const f = graph.files.get(file);
  if (f?.facts.symbols.some((s) => s.kind === 'class' && s.line <= line && s.endLine >= line && /^(?:dev|test|local|debug)|(?:dev|test|local)\w*(?:config|settings)$/i.test(s.name))) return true;
  // The function gives up earlier, outside development.
  const u = flow.units.find((x) => x.file === file && (x.name || x.route) && x.line <= line && x.line + x.text.split('\n').length > line);
  if (!u) return false;
  const before = u.text.split('\n').slice(0, line - u.line).join('\n');
  return ifs(before, lang).some((i) => (MODE.test(i.cond) || also?.test(i.cond)) && /^\s*(?:return|throw|raise)\b/.test(i.body));
}

/** `!name`, `name == null`, `name === "changeme"`, `name.length < 32`: a question about the setting itself. */
export function asksAbout(cond: string, name: string): boolean {
  const n = `(?:getenv\\(|environ\\.get\\(|\\benv\\.get\\(|\\[)?\\s*['"]?\\b${esc(name)}\\b['"]?\\s*[\\])]?`;
  return new RegExp(`(?:!|\\bnot\\s)\\s*\\(?\\s*(?:[\\w$]+\\??\\.)*${n}(?!\\s*(?:[!=]=|\\.\\s*(?:includes|has)))|\\b${n}\\s*(?:[!=]==?\\s*(?:undefined|null|['"\`]|[\\w$.]*(?:DEFAULT|INSECURE|FALLBACK|DEV|[dD]efault|[iI]nsecure|[fF]allback)[\\w$]*)|\\bis\\s+None|\\bin\\s*[[({]|\\??\\.\\s*(?:length|startsWith|startswith|includes)\\b)|len\\([^()]*\\b${esc(name)}\\b|['"]${esc(name)}['"]\\s+(?:not\\s+)?in\\b`).test(cond);
}

const insisted = new WeakMap<ProjectGraph, Map<string, boolean>>();

/** Does something in the project refuse to start without this setting, or with its default? */
export function mustBeSet(graph: ProjectGraph, name: string): boolean {
  let all = insisted.get(graph);
  if (!all) insisted.set(graph, (all = new Map()));
  let answer = all.get(name);
  if (answer === undefined) all.set(name, (answer = [...new Set(flowOf(graph).units.map((u) => u.file))].some((file) => insistsOn(graph, file, name))));
  return answer;
}

export function insistsOn(graph: ProjectGraph, file: string, name: string): boolean {
  const text = flowOf(graph).text(file);
  if (!text.includes(name)) return false;
  const quoted = new RegExp(`['"]${esc(name)}['"]`);
  return (
    ifs(text, langOf(graph, file)).some((i) => asksAbout(i.cond, name) && STOPS.test(i.body)) ||
    new RegExp(`(?<![.\\w])(?:assert|invariant|assert\\.ok)\\b\\s*\\(?\\s*[^,;\\n]*\\b${esc(name)}\\b`).test(text) ||
    // requireEnv('JWT_SECRET'), _check_default_secret("SECRET_KEY", value)
    new RegExp(`\\b\\w*(?:require|must|check|valid|assert|ensure|guard|orThrow|mandatory|needs?)\\w*\\s*\\(\\s*(?:[^(),]*,\\s*)?(?:\\[[^\\]]*)?['"]${esc(name)}['"]`, 'i').test(text) ||
    // A list of names, and a loop that stops for each one that is missing
    (quoted.test(text) && [...text.matchAll(/\[([^[\]]*)\]/g)].some((m) => quoted.test(m[1]!) && /^[\s\w'",.-]*$/.test(m[1]!)) && STOPS.test(text) && /process\.env\[\s*[\w$]+\s*\]|(?:environ\.get|getenv)\(\s*\w+\s*\)|\bnot\s+in\s+os\.environ/.test(text)) ||
    // A schema for the environment without a default for this one
    ((/process\.env|import\.meta\.env|validationSchema|ConfigModule/.test(text) || /env|config/i.test(file)) &&
      new RegExp(`(?<![\\w$.])${esc(name)}\\s*:\\s*(?:z|Joi|yup|v)\\b(?:(?!\\b(?:default|optional|nullish|catch)\\b)[^,\\n])*,?[ \\t]*$`, 'm').test(text))
  );
}

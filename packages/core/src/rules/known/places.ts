// Following a value back: where it is set, imported and exported.
import { lineAt, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { closing, readExpr } from '../expressions.js';
import { flowOf, type Unit } from '../taint.js';
import { esc, indentOf, type Lang, langOf } from './reading.js';
import { callOf, type Expr, known, type Known, memberOf, part, peeled, pieces, returnsOf } from './values.js';

/** What a name is set to: in this function, at the top of this file, or in the file it is imported from. */
export function places(graph: ProjectGraph, file: string, name: string, u?: Unit, depth = 0): Expr[] {
  const flow = flowOf(graph);
  const lang = langOf(graph, file);
  const inside = u && (u.name || u.route) ? u : undefined;
  if (inside) {
    const own = setsOf(inside.text, name, lang, false);
    if (own.length) return own.map(({ at, ...s }) => ({ file, line: flow.line(inside, at), u: inside, ...s }));
    if (inside.params.some((p) => p.names.some((n) => n.name === name))) return [];
  }
  const text = flow.text(file);
  const top = setsOf(text, name, lang, true);
  if (top.length) return top.map(({ at, ...s }) => ({ file, line: lineAt(text, at), ...s }));
  const from = importOf(graph, file, name);
  // Inside a function without a name: `module.exports = function (req, res, next) { const secret = … }`
  if (!from) return u && !inside ? setsOf(u.text, name, lang, false).map((s) => ({ file, line: flow.line(u, s.at), text: s.text, u })) : [];
  if (depth > 4) return [];
  return from.name === '*' ? [{ file: from.file, line: 1, text: '', module: true }] : exported(graph, from.file, from.name, depth + 1);
}

/** Assignments to a name. `top`: the ones at the top level of a file. */
function setsOf(text: string, name: string, lang: Lang, top: boolean): Array<{ at: number; text: string; ifEmpty?: boolean }> {
  if (!text.includes(name)) return [];
  const n = esc(name);
  const out: Array<{ at: number; text: string; ifEmpty?: boolean }> = [];
  const add = (m: RegExpMatchArray & { index: number }) => {
    const at = m.index + m[0].length;
    const value = readExpr(text, at, lang);
    // `const config = require("./config")` is an import, not a value.
    if (!/^(?:await\s+import|require)\s*\(\s*['"]\.[^()]*\)\s*(?:\.\s*[\w$]+\s*)?$/.test(value)) out.push({ at, text: value });
    return out.at(-1)?.at === at;
  };
  if (lang === 'py') {
    const lines = top ? text.split('\n') : [];
    for (const m of text.matchAll(new RegExp(`^([ \\t]*)${n}[ \\t]*(?::[^=\\n]+)?=(?!=)[ \\t]*`, 'gm'))) {
      if (top && m[1]) {
        let i = lineAt(text, m.index) - 2;
        while (i >= 0 && (!lines[i]!.trim() || indentOf(lines[i]!))) i--;
        if (!/^(?:if|elif|else|try|except|with)\b/.test(lines[i] ?? '')) continue;
      }
      add(m as RegExpMatchArray & { index: number });
    }
    return out;
  }
  const declared = top ? new RegExp(`^(?:export\\s+)?(const|let|var)\\s+${n}\\b`, 'm').exec(text) : undefined;
  if (!top || declared) {
    const again = top && declared![1] === 'const' ? `^(?:export\\s+)?const\\s+${n}` : `(?<![.\\w$])${n}`;
    for (const m of text.matchAll(new RegExp(`${again}\\s*(?::\\s*[^=;,\\n(){}]{1,100})?\\s*(\\?\\?|\\|\\|)?=(?![=>])\\s*`, 'gm'))) {
      // secret ??= "dev"
      if (add(m as RegExpMatchArray & { index: number }) && m[1]) Object.assign(out.at(-1)!, { text: `process.env.${name} || ${out.at(-1)!.text}`, ifEmpty: true });
    }
  }
  // const { JWT_SECRET = "dev" } = process.env
  for (const m of text.matchAll(new RegExp(`${top ? '^(?:export\\s+)?' : ''}(?:const|let|var)\\s*\\{([^{}]*\\b${n}\\b[^{}]*)\\}\\s*(?::[^=;\\n]+)?=\\s*`, 'gm'))) {
    const at = m.index + m[0].length;
    const rhs = readExpr(text, at, lang);
    if (/^\s*(?:await\s+import|require)\s*\(/.test(rhs)) continue;
    for (const p of splitArgs(m[1]!)) {
      const x = /^\s*([\w$]+)\s*(?::\s*([\w$]+))?\s*(?:=\s*([\s\S]+))?$/.exec(p);
      if (x && (x[2] ?? x[1]) === name) out.push({ at: x[3] ? m.index + m[0].indexOf(p) + p.indexOf(x[3]) : at, text: `${/^[\w$.]+$/.test(rhs) ? rhs : `(${rhs})`}.${x[1]}${x[3] ? ` || ${x[3].trim()}` : ''}` });
    }
  }
  // const { jwt: { secret } } = require("./config")
  for (const m of out.length ? [] : text.matchAll(new RegExp(`${top ? '^(?:export\\s+)?' : ''}(?:const|let|var)\\s*(?=\\{[^;=]{0,400}:\\s*\\{)`, 'gm'))) {
    const open = m.index + m[0].length;
    const end = closing(text, open);
    const eq = /^\s*=\s*/.exec(text.slice(end + 1, end + 20));
    const way = eq && wayTo(text.slice(open + 1, end), name);
    if (way) out.push({ at: end + 1 + eq[0].length, text: `${readExpr(text, end + 1 + eq[0].length, lang)}.${way.join('.')}` });
  }
  return out;
}

/** `jwt: { secret: key }` leads to `key` by way of `jwt` and `secret`. */
function wayTo(pattern: string, name: string): string[] | undefined {
  for (const p of splitArgs(pattern)) {
    const m = /^\s*([\w$]+)\s*(?::\s*(?:([\w$]+)|\{([\s\S]*)\}))?\s*$/.exec(p);
    if (!m) continue;
    const rest = m[3] === undefined ? undefined : wayTo(m[3], name);
    if (rest) return [m[1]!, ...rest];
    if (m[3] === undefined && (m[2] ?? m[1]) === name) return [m[1]!];
  }
  return undefined;
}

/** The file a name comes from, and what it is called there: `default`, or `*` for the whole file. */
export function importOf(graph: ProjectGraph, file: string, name: string): { file: string; name: string } | undefined {
  const text = flowOf(graph).text(file);
  const n = esc(name);
  if (langOf(graph, file) === 'py') {
    const original = new RegExp(`\\b(\\w+)\\s+as\\s+${n}\\b`).exec(text)?.[1] ?? name;
    for (const imp of graph.files.get(file)?.facts.imports ?? []) {
      if (!imp.names.includes(original) && !(imp.source === original && !imp.names.length)) continue;
      const whole = graph.resolve(file, imp.names.length ? { ...imp, source: [imp.source, original].filter(Boolean).join('.'), names: [] } : imp).target;
      if (whole?.endsWith('.py') && graph.files.has(whole)) return { file: whole, name: '*' };
      const target = graph.resolve(file, imp).target;
      if (target && graph.files.has(target)) return { file: target, name: original };
    }
    return undefined;
  }
  for (const m of text.matchAll(/\bimport\s+(?!type\b)([^'";]{1,2000}?)\s+from\s*['"]([^'"]+)['"]|\b(?:const|let|var)\s+([\w$]+|\{[^{}]*\})\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)(?:\s*\.\s*([\w$]+))?/g)) {
    const clause = (m[1] ?? m[3])!;
    if (!clause.includes(name)) continue;
    const named = new RegExp(`[{,]\\s*(?:type\\s+)?(?:([\\w$]+)\\s*(?:as\\s+|:\\s*))?${n}\\s*(?=[,}])`).exec(clause);
    const theirs = named ? (named[1] ?? name) : new RegExp(`\\*\\s+as\\s+${n}$`).test(clause) ? '*' : new RegExp(`^${n}\\b`).test(clause) ? (m[5] ?? 'default') : undefined;
    const target = theirs && graph.resolveJs(file, (m[2] ?? m[4])!).target;
    if (target && graph.files.has(target)) return { file: target, name: theirs };
  }
  return undefined;
}

/** What a file exports under a name. */
export function exported(graph: ProjectGraph, file: string, name: string, depth: number): Expr[] {
  const text = flowOf(graph).text(file);
  if (file.endsWith('.json')) {
    if (text.length > 50_000) return [];
    const json = part({ file, line: 1, text }, 0, text);
    const one = name === 'default' ? json : property(graph, json, name, depth + 1);
    return one ? [one] : [];
  }
  const at = (re: RegExp): Expr | undefined => {
    const m = re.exec(text);
    return m ? { file, line: lineAt(text, m.index + m[0].length), text: readExpr(text, m.index + m[0].length, langOf(graph, file)) } : undefined;
  };
  const all = at(/^[ \t]*(?:export\s+default\s+|module\.exports\s*=\s*)/m);
  if (name === 'default') return all ? [all] : [];
  const own = setsOf(text, name, langOf(graph, file), true).map((s) => ({ file, line: lineAt(text, s.at), text: s.text }));
  if (own.length) return own;
  const direct = at(new RegExp(`^[ \\t]*(?:module\\.)?exports\\.${esc(name)}\\s*=\\s*`, 'm')) ?? (all?.text.startsWith('{') ? property(graph, all, name, depth + 1) : undefined);
  if (direct) return [direct];
  if (depth > 4) return [];
  // export { env } from "./env", export * from "./env"
  for (const m of text.matchAll(/\bexport\s*(\*|\{[^{}]*\})\s*from\s*['"]([^'"]+)['"]/g)) {
    if (m[1] !== '*' && !new RegExp(`\\b${esc(name)}\\b`).test(m[1]!)) continue;
    const target = graph.resolveJs(file, m[2]!).target;
    const found = target && graph.files.has(target) ? exported(graph, target, name, depth + 1) : [];
    if (found.length) return found;
  }
  return langOf(graph, file) === 'py' ? places(graph, file, name, undefined, depth + 1) : [];
}

/** The value a property of an object, a schema, a class or a module has. */
export function property(graph: ProjectGraph, given: Expr, prop: string, depth: number): Expr | undefined {
  if (depth > 9) return undefined;
  const flow = flowOf(graph);
  if (given.module) return exported(graph, given.file, prop, depth)[0];
  const e = peeled(given);
  const t = e.text;
  const lang = langOf(graph, e.file);
  if (t.startsWith('{')) {
    const spreads: Expr[] = [];
    for (const p of pieces(e, 1, t.slice(1, closing(t, 0)))) {
      const kv = /^(?:["']([\w.$-]+)["']|([\w$]+))\s*(?::\s*([\s\S]+))?$/.exec(p.text);
      if (kv && (kv[1] ?? kv[2]) === prop) return { ...(kv[3] ? part(p, p.text.length - kv[3].length, kv[3]) : { ...p, text: prop }), key: prop };
      const spread = /^(?:\.\.\.|\*\*)\s*([\s\S]+)$/.exec(p.text);
      if (spread) spreads.push({ ...p, text: spread[1]! });
    }
    for (const s of spreads) {
      const found = property(graph, s, prop, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  if (t === 'this' || t === 'self') {
    const file = flow.text(e.file);
    const all = [...file.matchAll(new RegExp(lang === 'py' ? `\\bself\\.${esc(prop)}\\s*(?::[^=\\n]+)?=(?!=)\\s*` : `(?:\\bthis\\.|\\b(?:private|public|protected|readonly|static)\\s+)${esc(prop)}\\s*(?::[^=;\\n]+)?=(?![=>])\\s*`, 'g'))];
    const at = all.length === 1 ? all[0]!.index + all[0]![0].length : -1;
    return at < 0 ? undefined : { file: e.file, line: lineAt(file, at), text: readExpr(file, at, lang), u: e.u };
  }
  const arrow = lang === 'js' ? /^(?:async\s*)?\([^()]*\)\s*(?::[^={}()]+)?=>\s*(?=\()/.exec(t) : null;
  if (arrow) return property(graph, part(e, arrow[0].length, t.slice(arrow[0].length)), prop, depth + 1);
  const call = callOf(t);
  if (call?.callee === 'require') {
    const target = graph.resolveJs(e.file, call.args.trim().slice(1, -1)).target;
    const all = target && graph.files.has(target) ? exported(graph, target, 'default', depth + 1)[0] : undefined;
    return all ? property(graph, all, prop, depth + 1) : target && graph.files.has(target) ? exported(graph, target, prop, depth + 1)[0] : undefined;
  }
  const same = call && /^([\s\S]+)\.(?:strict|passthrough|strip|loose|readonly)$/.exec(call.callee);
  if (same) return property(graph, { ...e, text: same[1]! }, prop, depth + 1);
  if (call) {
    const parsed = /^([\s\S]+)\.(?:parse|safeParse|parseAsync|validateSync|cast|validate)$/.exec(call.callee);
    if (parsed) return property(graph, { ...e, text: parsed[1]! }, prop, depth + 1);
    for (const a of pieces(e, call.at, call.args)) {
      if (a.text.startsWith('{')) {
        // createEnv({ server: { JWT_SECRET: … } })
        for (const where of [undefined, 'server', 'shared', 'schema']) {
          const o = where ? property(graph, a, where, depth + 1) : a;
          const found = o && property(graph, o, prop, depth + 1);
          if (found) return found;
        }
      } else if (/^[\w$]+$/.test(a.text) && !/^(?:process|env)$/.test(a.text)) {
        const found = property(graph, a, prop, depth + 1);
        if (found) return found;
      }
    }
    const maker = /^(?:new)?([\w$]+)$/.exec(call.callee)?.[1];
    if (!maker) return undefined;
    const inClass = classField(graph, e.file, maker, prop);
    if (inClass) return inClass;
    const helper = flow.resolve(e.file, maker);
    for (const r of helper ? returnsOf(helper) : []) {
      const found = property(graph, { file: helper!.file, line: flow.line(helper!, r.at), text: r.text, u: helper }, prop, depth + 1);
      if (found) return found;
    }
    // const config = configuration(), from a file that exports a function without a name
    const made = helper ? undefined : places(graph, e.file, maker, e.u)[0];
    return made && /=>/.test(made.text) ? property(graph, made, prop, depth + 1) : undefined;
  }
  const name = /^[A-Za-z_$][\w$]*$/.exec(t)?.[0];
  if (name) {
    const sets = places(graph, e.file, name, e.u);
    if (sets.length) return property(graph, sets[0]!, prop, depth + 1);
    // `settings: Settings = Depends(get_settings)`, and a class used directly
    const type = /^([A-Z]\w*)/.exec(e.u?.params.find((p) => p.names.some((n) => n.name === name))?.type ?? '')?.[1];
    return classField(graph, e.file, type ?? name, prop);
  }
  const member = memberOf(t);
  if (!member) return undefined;
  // `parsed.data.JWT_SECRET`
  if (/^(?:data|value|output)$/.test(member.field)) return property(graph, { ...e, text: member.object }, prop, depth + 1);
  const inner = property(graph, { ...e, text: member.object }, member.field, depth + 1);
  return inner && property(graph, inner, prop, depth + 1);
}

/** The default of a field: `class Settings(BaseSettings): SECRET_KEY: str = "…"`. */
function classField(graph: ProjectGraph, file: string, name: string, prop: string): Expr | undefined {
  let at = file;
  let cls = graph.files.get(at)?.facts.symbols.find((s) => s.kind === 'class' && s.name === name);
  if (!cls) {
    const from = importOf(graph, file, name);
    if (!from) return undefined;
    at = from.file;
    cls = graph.files.get(at)?.facts.symbols.find((s) => s.kind === 'class' && (s.name === from.name || from.name === 'default'));
    if (!cls) return undefined;
  }
  const lines = flowOf(graph).linesOf(at).slice(cls.line - 1, cls.endLine);
  const text = lines.join('\n');
  const py = langOf(graph, at) === 'py';
  const m = new RegExp(`^[ \\t]+(?:(?:public|private|protected|static|readonly)\\s+)*${esc(prop)}\\s*(?::[^=;\\n]+)?=(?![=>])\\s*`, 'm').exec(text);
  if (!m) return undefined;
  const from = m.index + m[0].length;
  const value = readExpr(text, from, py ? 'py' : 'js');
  const line = cls.line - 1 + lineAt(text, from);
  // Settings classes read the environment first, so what is written there is only the default.
  const settings = py && /^class\s+\w+\([^)]*Settings\b/m.test(text) && /^[rbuRBU]?["']/.test(value);
  return { file: at, line, text: settings ? `Field(${value})` : value, key: prop };
}

const startValues = new WeakMap<ProjectGraph, Map<string, Expr>>();

/** `process.env.JWT_SECRET ??= "dev"`, `os.environ.setdefault("SECRET_KEY", "dev")` */
export function setAtStart(graph: ProjectGraph, name: string, depth: number): Known | undefined {
  let all = startValues.get(graph);
  if (!all) {
    startValues.set(graph, (all = new Map()));
    const flow = flowOf(graph);
    for (const u of flow.units) {
      if (!/\bprocess\.env|environ\.setdefault/.test(u.text)) continue;
      for (const m of u.text.matchAll(/\bprocess\.env(?:\.(\w+)|\[\s*['"](\w+)['"]\s*\])\s*(\?\?|\|\|)?=(?![=>])\s*|\benviron\.setdefault\(\s*['"](\w+)['"]\s*,\s*/g)) {
        const at = m.index + m[0].length;
        const env = (m[1] ?? m[2] ?? m[4])!;
        const text = readExpr(u.text, at, u.lang);
        all.set(env, { file: u.file, line: flow.line(u, at), text: u.lang === 'js' && m[3] ? `process.env.${env} || ${text}` : u.lang === 'py' ? `os.getenv("${env}", ${firstPiece(text)})` : text, u });
      }
    }
  }
  const e = all.get(name);
  return e && known(graph, e, depth + 1);
}
const firstPiece = (s: string) => splitArgs(s)[0]!.trim();

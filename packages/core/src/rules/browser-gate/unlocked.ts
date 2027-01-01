// What the right password does.
import { closing, literals, readExpr } from '../expressions.js';
import { esc, functionAround, opening, scopeEnd, snake, valueBefore } from './reading.js';
import { Browser, MARKUP } from './browser.js';
/** A line of text or an icon beside the field, not the thing that was locked. */
const A_REMARK = /^(?:p|span|small|em|strong|b|i|li|label|svg|img)$|(?:Icon|Error|Warning|Warn|Alert|Hint|Message|Badge|Toast|Tooltip|Feedback|Text)$/;

/** Two halves of `right ? a : b`, when the rest of an expression holds that. */
function choice(rest: string): [string, string] | undefined {
  let split = -1;
  let nested = 0;
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i]!;
    if (c === '(' || c === '[' || c === '{') i = closing(rest, i);
    else if (c === '"' || c === "'" || c === '`') i += Math.max(1, literals(rest.slice(i), 'js')[0]?.end ?? 1) - 1;
    else if (c === '?' && rest[i + 1] === '?') i++;
    else if (c === '?' && rest[i + 1] !== '.') {
      if (split < 0) split = i;
      else nested++;
    } else if (c === ':' && split >= 0 && nested-- === 0) return [rest.slice(split + 1, i), rest.slice(i + 1)];
  }
  return undefined;
}

/** What runs after `if (…)`: its block, or the `else` and whatever an early exit leaves to run. */
function branch(text: string, at: number, right: boolean): string {
  const from = at + /^\s*/.exec(text.slice(at))![0].length;
  const end = text[from] === '{' ? closing(text, from) + 1 : from + readExpr(text, from, 'js').length;
  const then = text.slice(from, end);
  if (right) return then;
  const other = /^\s*;?\s*else\b\s*/.exec(text.slice(end, end + 60));
  if (other) {
    const start = end + other[0].length;
    return text[start] === '{' ? text.slice(start, closing(text, start) + 1) : text.slice(start, scopeEnd(text, start));
  }
  return /\b(?:return|throw|break|continue)\b/.test(then) ? text.slice(end, scopeEnd(text, end)) : '';
}

/** Calls that ask a question about a list or wrap a value: what they give back stands for the comparison inside. */
const ASKS = /^(?:some|find|filter|findIndex|findLast|every|Boolean|Number|computed|useMemo|useState|ref|signal|\$derived|createMemo)$/;

/** The code that runs once the comparison at [from, to) has found the right password. */
export function whenRight(b: Browser, file: string, from: number, to: number, right: boolean, hops = 0): string {
  if (hops > 7) return '';
  const text = b.text(file);
  const again = (f: number, t: number, r = right) => whenRight(b, file, f, t, r, hops + 1);
  const not = /!\s*$/.exec(text.slice(Math.max(0, from - 4), from));
  if (not) return again(from - not[0].length, to, !right);
  // `.find(…) !== undefined`, `.indexOf(…) === -1`, `.filter(…).length > 0`
  const after = /^\s*(?:(?:\.\s*length\s*)?(>=?|===?|!==?)\s*(-1|0|1|null|undefined|true|false)\b|\.\s*length\b)/.exec(text.slice(to, to + 60));
  if (after) {
    const none = /^(?:-1|0|null|undefined|false)$/.test(after[2] ?? '');
    return again(from, to + after[0].length, (after[1]?.startsWith('=') && none) || (after[1]?.startsWith('!') && !none) ? !right : right);
  }
  const open = opening(text, from);
  // set({ isAdmin: pin === PIN })
  const entry = open >= 0 && text[open] === '{' ? /[{,]\s*([\w$]+)\s*:\s*$/.exec(text.slice(Math.max(0, from - 80), from))?.[1] : undefined;
  if (entry) return right ? `{ ${entry}: true }` : '';
  const rest = readExpr(text, to, 'js');
  const halves = choice(rest);
  if (open >= 0 && text[open] === '(') {
    const close = closing(text, open);
    const callee = /([\w$]+)\s*(?:<[^<>()]*>)?\s*$/.exec(text.slice(Math.max(0, open - 80), open))?.[1];
    if (callee === 'if') {
      const taken = branch(text, close + 1, right);
      const settles = /\bresolve\s*\(/.test(taken);
      // `if (pin === PIN) return true`: the one who asked goes on.
      if (!settles && !/\breturn\s+(?!false\b|null\b|undefined\b|set[A-Z])[^\s;}]/.test(taken)) return taken;
      return `${taken}\n${askers(b, file, from, hops, settles || /\bthrow\b/.test(branch(text, close + 1, !right)))}`;
    }
    if (halves) return right ? halves[0] : halves[1];
    if (!callee || /^(?:return|await|case|typeof|else|in|of)$/.test(callee)) return again(open, close + 1);
    if (ASKS.test(callee)) return again(valueBefore(text, open), close + 1);
    if (/^set[A-Z]/.test(callee)) return right ? `${callee}(true)` : '';
    return right && /^\s*&&/.test(rest) ? rest : '';
  }
  if (halves) return right ? halves[0] : halves[1];
  // The start of this statement: `const ok = …`, `isAdmin = …`, `return …`
  const start = Math.max(open + 1, from - 600);
  const made = [...text.slice(start, from).matchAll(/\b(const|let|var)\s+([\w$]+)\s*(?::[^=;\n]{1,60})?=(?![=>])\s*|(?<![\w$.])((?:[\w$]+\s*\.\s*)*[\w$]+)\s*=(?![=>])\s*|\breturn\b\s*/g)].filter((m) => {
    const at = start + m.index + m[0].length;
    return at + readExpr(text, at, 'js').length >= to;
  })[0];
  const lead = made ? text.slice(start + made.index + made[0].length, from) : '';
  const name = made?.[2] ?? made?.[3];
  if (made && !name) return right ? askers(b, file, from, hops) : '';
  if (name && /=>/.test(lead)) return right ? callers(b, file, name.replace(/^.*\./, ''), hops) : '';
  if (name) {
    if (!made![1]) return right ? `${name} = true` : '';
    // `const unlocked = computed(…)` is often only used in the template.
    let out = right && MARKUP.test(file) && new RegExp(`\\b(?:v-if|v-show|x-show)\\s*=\\s*["']\\s*${esc(name)}\\s*["']|\\{#if\\s+${esc(name)}\\s*\\}`).test(b.graph.read(file)) ? `${name} = true` : '';
    let uses = 0;
    for (const m of text.slice(to, scopeEnd(text, to)).matchAll(new RegExp(`(?<![\\w$.])${esc(name)}(?![\\w$])(?!\\s*(?::|=(?!=)))`, 'g'))) {
      if (uses++ > 7) break;
      out += `\n${again(to + m.index, to + m.index + m[0].length)}`;
    }
    return out;
  }
  return right && /^\s*&&/.test(rest) ? rest : '';
}

/** const signIn = (email, password) => new Promise((resolve, reject) => { … }) */
const PROMISED = /(?:\b(?:const|let|var)\s+|[{,;]\s*)([\w$]+)\s*(?:=|:)\s*(?:async\s*)?\((?:[^()]|\([^()]*\))*\)\s*(?::[^;]{1,120}?)?=>\s*(?:new\s+)?Promise\s*(?:<[^()]*>\s*)?$/;

/** What happens after the function around this place has said yes. `throws`: a wrong password ends the one who asked. */
export function askers(b: Browser, file: string, at: number, hops: number, throws = false): string {
  const text = b.text(file);
  for (let f = functionAround(text, at), i = 0; f && i < 4; f = functionAround(text, f.open), i++) {
    const outer = opening(text, f.open);
    const callee = outer >= 0 && text[outer] === '(' ? /([\w$]+)\s*(?:<[^()]*>\s*)?$/.exec(text.slice(Math.max(0, outer - 60), outer))?.[1] : undefined;
    if (callee && ASKS.test(callee)) return whenRight(b, file, valueBefore(text, outer), closing(text, outer) + 1, true, hops + 1);
    if (f.name) return callers(b, file, f.name, hops, throws);
    const promised = callee === 'Promise' ? PROMISED.exec(text.slice(Math.max(0, outer - 400), outer))?.[1] : undefined;
    if (promised) return callers(b, file, promised, hops, throws);
    // The answer of a timer or a promise belongs to the function further out.
    if (callee !== 'setTimeout' && callee !== 'Promise') return '';
  }
  return '';
}

function callers(b: Browser, file: string, name: string, hops: number, throws = false): string {
  let out = '';
  let n = 0;
  const scan = (rel: string, local: string) => {
    const text = b.text(rel);
    for (const m of text.matchAll(new RegExp(`(?<![\\w$.])(?:await\\s+)?(?:[\\w$]+\\s*\\.\\s*)*${esc(local)}\\s*\\(`, 'g'))) {
      const end = closing(text, m.index + m[0].length - 1) + 1;
      if (/\bfunction\s*$/.test(text.slice(Math.max(0, m.index - 12), m.index)) || /^\s*(?::[^={}\n]+)?\{/.test(text.slice(end, end + 60)) || n++ > 6) continue;
      out += `\n${whenRight(b, rel, m.index, end, true, hops + 1)}`;
      if (throws) out += `\n${/^await\b/.test(m[0]) ? text.slice(end, scopeEnd(text, end)) : readExpr(text, end, 'js')}`;
    }
  };
  scan(file, name);
  for (const other of b.files) {
    if (other === file || n > 6 || !b.text(other).includes(name)) continue;
    for (const [local, imp] of b.imports(other)) if (imp.name === name && b.origin(other, local)?.file === file) scan(other, local);
  }
  return out;
}

const STORES = /\b(?:local|session)Storage\s*(?:\.\s*setItem\s*\(|\.\s*(?!setItem|getItem|removeItem|clear\b)\w+\s*=(?!=)|\[[^\]]+\]\s*=(?!=))|\bdocument\s*\.\s*cookie\s*=(?!=)|\bCookies?\s*\.\s*set\s*\(|\bsetCookie\s*\(|\bAsyncStorage\s*\.\s*setItem\s*\(/;
const GOES = /\bnavigate\s*\(|\b(?:router|history|navigation|nav)\s*\.\s*(?:push|replace|navigate\w*|reset)\s*\(|\blocation\s*(?:\.\s*(?:href|assign|replace))?\s*(?:=(?!=)|\()|\b(?:goto|navigateTo|redirect|setLocation)\s*\(|<Navigate\b/;
const OPENS = /\.\s*hidden\s*=\s*false|\.\s*removeAttribute\s*\(\s*['"]hidden|\.\s*classList\s*\.\s*remove\s*\(\s*['"][\w-]*(?:hid|none|lock|blur|invisible)|\.\s*classList\s*\.\s*(?:add|toggle)\s*\(\s*['"][\w-]*(?:visible|show|unlock|open|active|auth)|\.\s*style\s*\.\s*(?:display|visibility)\s*=\s*['"](?:block|flex|grid|visible|inline\S*|table|initial)?['"]|\)\s*\.\s*(?:show|fadeIn|slideDown)\s*\(|(?:gate|login|lock|overlay|pass\w*|pin|auth)\w*['"]?\s*\)?\s*\.\s*(?:style\s*\.\s*display\s*=\s*['"]none|remove\s*\(|hidden\s*=\s*true|classList\s*\.\s*add\s*\(\s*['"][\w-]*hid)/i;
const LETS_IN = /(?<![\w$])(?:unlock\w*|grant\w*|show(?:App|Admin\w*|Dashboard\w*|Content|Panel|Site|Main\w*|Secret\w*)|on(?:Login|LogIn|LoggedIn|Unlock\w*|Auth\w*|Success|SignIn|Enter|Verified|Correct|Access\w*)|login|logIn|signIn|loadDashboard|loadAdmin\w*|enterSite|initApp|initDashboard|authenticate)\s*\(/;
/** dispatch({ type: 'LOGIN_SUCCESS' }), dispatch(setUser(…)), commit('SET_AUTH', true) */
const TELLS = /\b(?:dispatch|commit)\s*\(\s*(?:(?:\{[^{}]{0,80}\btype\s*:\s*)?['"`](?![^'"`]*(?:fail|err|out))[^'"`]*(?:log_?-?in|sign_?-?in|auth|unlock|set_?user|admin)|(?:login|logIn|signIn|setAuth\w*|setUser|setCredentials|setLoggedIn|unlock\w*)\b)/i;
const OPEN_VIEW = /\bset(?:Current|Active)?(?:View|Page|Screen|Step|Mode|Stage|Phase)\s*\(\s*['"][^'"]*(?:admin|dash|home|app|main|panel|content|site|unlocked|inside)/i;
/** Sign-ins that a server answers. What was compared before is only a first hurdle. */
const SERVER_SIGN_IN = /\bsign_?(?:In|Up)(?:With\w+)?\s*\(\s*(?:\{|[\w$.]+\s*,)|\bcreateUser\w*\s*\(|\.\s*auth\s*\.\s*\w+\s*\(|\b(?:fetch|post)\s*\(\s*['"`][^'"`]*\/(?:login|signin|sign-in|signup|sign-up|register|auth|session|verify)\b/;

/** To an error page, or back to the sign-in page. */
const SENT_AWAY = /[^;\n]*(?:\b(?:navigate|push|replace|assign|goto|navigateTo|redirect)\s*\(\s*|\b(?:href|location)\s*=\s*)(['"`])(?:[^'"`\n]*\/)?(?:log-?in|sign-?in|errors?|denied|access-denied|forbidden|unauthori[sz]ed|fail\w*|wrong|invalid|locked|blocked|declined)(?:\.html?)?(?:[?#][^'"`\n]*)?\1[^;\n]*/gi;

const opensName = (name: string) => {
  const n = snake(name);
  return /(?:^|_)(?:auth\w*|logged(?:_?in)?|log_?in|signed_?in|sign_in|is_?admin|admin|unlock(?:ed)?|access\w*|verified|grant(?:ed)?|allow(?:ed)?|permitted|entered|user|role|session|show_(?:app|admin|content|dashboard|site|page|panel|secret))(?:_|$)/.test(n) && !/err|fail|invalid|loading|attempt|modal|dialog|message|menu|denied|deny|password|pin$/.test(n);
};

/** Does this code let someone in: remember them, take them to a page, or show what was hidden? */
export function letsIn(b: Browser, file: string, code: string, depth = 0): boolean {
  if (!code.trim() || SERVER_SIGN_IN.test(code)) return false;
  // `errorBox.style.display = 'block'` shows something too.
  const calm = code.replace(/[^;\n]*\b(?:\w*[eE]rr(?:or)?\w*|\w*[wW]arn\w*|\w*[hH]int\w*|toast)\b\s*[.(][^;\n]*/g, '').replace(/[^;\n]*\(\s*['"`][^'"`\n]*(?:change|reset|forgot|new|set)-?_?pass[^;\n]*/gi, '').replace(SENT_AWAY, '');
  if (STORES.test(calm) || GOES.test(calm) || OPENS.test(calm) || LETS_IN.test(calm) || TELLS.test(calm) || OPEN_VIEW.test(calm)) return true;
  const shown = /^\s*\(?\s*<([A-Za-z][\w.]*|(?=>))|\breturn\s*\(?\s*<([A-Za-z][\w.]*|(?=>))/.exec(calm);
  if (shown && !A_REMARK.test(shown[1] ?? shown[2] ?? '')) return true;
  for (const m of calm.matchAll(/(?<![\w$.])set([A-Z][\w$]*)\s*\(\s*(?!false\b|null\b|undefined\b|''|""|\))/g)) if (opensName(m[1]!)) return true;
  for (const m of calm.matchAll(/(?<!\b(?:const|let|var)\s+)(?<![\w$])([\w$]+)(?:\s*\.\s*value)?\s*(?:=(?![=>])\s*|\.\s*set\s*\(\s*)(?!false\b|null\b|undefined\b|''|"")/g)) if (opensName(m[1]!)) return true;
  // set({ isAuthenticated: true })
  for (const m of calm.matchAll(/(?<![\w$])([\w$]+)\s*:\s*(?:true|!0)\b/g)) if (opensName(m[1]!)) return true;
  if (depth) return false;
  const called = new Set([...calm.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]!));
  return [...called].slice(0, 12).some((name) => {
    const from = b.origin(file, name) ?? { file, name };
    const def = from.name === 'default' ? undefined : b.define(from.file, from.name);
    return !!def && def.text.length < 6000 && letsIn(b, from.file, def.text, 1);
  });
}

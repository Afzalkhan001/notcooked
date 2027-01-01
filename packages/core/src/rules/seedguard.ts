// Scripts that fill a database with demo data and refuse to run anywhere but on a developer's computer.
// They come in every language, so this reads lines and not a syntax.
import { insideParens } from '../code.js';

/** Words for a developer's computer. `TEST_DATABASE_URL` is none of them: it only names a setting. */
const DEV = /(?:^|[^a-z_]|is_?)(?:dev(?:elopment)?|local(?:host|ly)?|debug|test(?:ing)?)(?:_?(?:hosts?|only|mode|names?|envs?|environments?|addresses|database|db|ur[il]))?(?![a-z_])|127\.0\.0\.1|::1\b/i;
const PROD = /(?:^|[^a-z_]|is_?)prod(?:uction)?(?![a-z_])/i;
const NOT = /!|\bnot\b|<>|\s-ne\s|-1\b|<\s*0/i;
/** What makes a script stop. A bare `return` does too, one with a value belongs to some helper. */
const LEAVES = /\b(?:throw|raise|_?exit|abort|die|fail|panic|log\.Fatalf?)\b|\breturn\s*(?:;|\}|$)/m;
/** `assertLocalDatabase(url)`, `refuse_outside_dev()`: the name says what it does. */
const ASKS_BY_NAME = /\b(?:assert|ensure|require|refuse|only)_?(?:\w+_)?\w{0,20}?(?:local|dev|non_?prod)\w*\s*\(/i;

/** Is a condition true everywhere but on a developer's computer? `turned` is for `unless` and for what an assertion asks. */
const elsewhere = (condition: string, turned: boolean): boolean =>
  condition.split(/&&|\|\||\band\b|\bor\b/).some((part) => {
    const not = NOT.test(part) !== turned;
    return (DEV.test(part) && not) || (PROD.test(part) && !not);
  });

/** Does a script give up by itself unless it runs on a developer's computer? */
export function staysLocal(text: string): boolean {
  if (ASKS_BY_NAME.test(text)) return true;
  const lines = text.split('\n');
  return lines.some((line, i) => {
    // `// throw if this is not local` is a plan, not a guard.
    if (line.length > 1000 || /^\s*(?:#|\/\/|\/?\*|--)/.test(line)) return false;
    const shell = /^\s*(\[\[?\s.*?\s\]\]?)\s*(&&|\|\|)(.*)$/.exec(line);
    if (shell) return LEAVES.test(shell[3]!) && elsewhere(shell[1]!, shell[2] === '||');
    const asserted = /(?<![\w.])(?:assert|invariant)(?:\.ok)?\b[\s(]+(.*)$/.exec(line);
    if (asserted) return elsewhere(asserted[1]!.split(/,\s*[f"'`]/)[0]!, true);
    const m = /(?<![\w.$])(if|unless)\b\s*(.*)$/.exec(line);
    if (!m) return false;
    const before = line.slice(0, m.index);
    // Ruby: `abort('…') unless Rails.env.local?`
    if (LEAVES.test(before)) return elsewhere(m[2]!, m[1] === 'unless');
    let condition = m[2]!;
    let body = m[2]!;
    let from = i + 1;
    if (condition.startsWith('(')) {
      // Long conditions go over several lines.
      const rest = [condition, ...lines.slice(i + 1, i + 12)].join('\n');
      condition = insideParens(rest, 0);
      body = rest.slice(condition.length + 2).split('\n', 1)[0]!;
      from += condition.split('\n').length - 1;
    }
    if (!elsewhere(condition, m[1] === 'unless')) return false;
    const indent = /^\s*/.exec(line)![0].length;
    for (const l of lines.slice(from, from + 8)) {
      // In C# and PHP the brace often has a line of its own.
      if (l.trim() && l.trim() !== '{' && /^\s*/.exec(l)![0].length <= indent) break;
      body += `\n${l}`;
    }
    return LEAVES.test(body);
  });
}

// What an endpoint does with the data: does it change something, and does it hand out what belongs to people?
// The work is often done by a service that the handler calls, so calls into the project are followed.
import { insideParens, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { readExpr } from './expressions.js';
import { reaches } from './reach.js';
import { flowOf, type Unit } from './taint.js';

const JS_DB_WRITE =
  /\.(insert|update|upsert|delete|remove|destroy|createMany|updateMany|deleteMany|save|rpc|(?:update|delete|insert|replace)One|insertMany|bulkWrite|bulkCreate|findByIdAnd(?:Update|Delete|Remove)|findOneAnd(?:Update|Delete|Replace|Remove))\s*\(|\.(create)\s*\(\s*\{|\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b|\b(writeFile|unlink|rm)\s*\(/i;
const PY_DB_WRITE =
  /session\.(add|commit|delete|merge|execute)|db\.(add|commit|delete|execute|insert|update)|objects\.(create|update|bulk_create|get_or_create|update_or_create)|\.(save|delete)\(\)|\.(insert_one|insert_many|update_one|update_many|delete_one|delete_many|replace_one)\(|\.table\([^)]*\)\.(insert|update|upsert|delete)|\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/i;
/** SQLAlchemy: `delete(Order).where(…)` */
const PY_STATEMENT = /(?<![\w.])(?:sa\.)?(?:insert|update|delete)\(\s*[A-Z]\w*\s*\)/;
const PY_SELECT = /\bselect\(|\bSELECT\s/;
const JS_DB_READ = /\.(findMany|findUnique|findFirst|select|query|execute|selectFrom|aggregate)\s*(?:<[^>]*>)?\(|\bSELECT\s/i;
const PY_DB_READ = /\.query\b|\bselect\(|\.objects\.|\.table\(|\.execute\(/;
/** Writes and reads through the SDKs of AWS, Azure and Google, which the patterns for ordinary databases do not know. */
const CLOUD_WRITE = /\b(?:Put|Update|Delete|BatchWrite|TransactWrite)(?:Item|Items|Object|Objects)?Command\s*\(|\.(?:put_item|update_item|delete_item|batch_writer|put_object|upsert_item|create_item|replace_item|delete_object)\s*\(|\.(?:putItem|updateItem|deleteItem|batchWrite|put|upsert|upload)\s*\(\s*\{|\.items\s*\.\s*(?:create|upsert)\s*\(|\.item\([^()]*\)\s*\.\s*(?:delete|replace|patch)\s*\(|\.doc\([^()]*\)\s*\.\s*(?:set|update|delete)\s*\(/;
const CLOUD_READ = /\b(?:Scan|Query|GetItem|Get|BatchGet|ExecuteStatement)(?:Item)?Command\s*\(|\.(?:scan|get_item|query|query_items|read_all_items)\s*\(|\.(?:getItem|readAll|fetchAll)\s*\(|\.collection\([^()]*\)[\s\S]{0,60}\.(?:get|find)\s*\(/;

/** Cookies, headers, hashes and lists in memory have methods with the same names, and store nothing. */
const NOT_STORED = /\b(?:(?:\w*[cC]ookies?(?:Store|Jar)?|\w*[hH]eaders|\w*[pP]arams|\w*[fF]ormData|\w*[hH]ash|\w*[hH]mac|(?:req|request|ctx|c)\s*\.\s*session)\s*(?:\(\s*\)\s*\)?)?|createH(?:ash|mac)\([^()\n]*(?:\([^()\n]*\)[^()\n]*)?\))\s*\.\s*(?:delete|set|update|save|remove|destroy)\s*\(/g;

export const EXPORT_PATH = /(^|[/_-])export([/_.-]|$)/i;
/** Work that costs money or reaches other people. */
export const COSTLY = /\bfetch\s*\(|\baxios\b|openai|anthropic|\bgenerateText\b|\bstreamText\b|\bresend\b|sendgrid|twilio|\bsend_?(?:mail|email|sms|message)\w*\s*\(|\.emails\.send|\bhttpx\.|\brequests\.(?:post|get)\(/i;

/** `ordersForGuest` → orders, for, guest. Whole words, so that `shipping` is not a `ping`. */
export const words = (name: string): string[] => name.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);

export const changesData = (text: string, py: boolean): boolean => {
  // `db.execute(select(User))` reads. With nothing to go by, `db.execute(statement)` is taken for a change.
  const stored = py ? (PY_SELECT.test(text) ? text.replace(/\b(?:session|db)\.execute\b/g, '_') : text) : text.replace(NOT_STORED, '_(');
  return (py ? PY_DB_WRITE : JS_DB_WRITE).test(stored) || CLOUD_WRITE.test(stored) || (py && PY_STATEMENT.test(stored));
};

export const readsData = (text: string, py: boolean): boolean => (py ? PY_DB_READ : JS_DB_READ).test(text) || CLOUD_READ.test(text);

/** Does the link itself prove who is asking, with a one-time token, a code or a signature? An error code does not. */
export const provesItself = (text: string): boolean => /\b(?:\w*token\w*|signature|secret|otp|code)\b/i.test(text.replace(/\b(?:e|ex|err|error)\w*\s*\??\.\s*code\b|\bcode\s*:\s*['"`\d]/g, ' '));

/** Looks a token up in the database: `where token_hash = $1`, `OneTimeToken.token_hash == …`, `{ where: { inviteToken } }`, `.eq('token', …)`. */
const FINDS_TOKEN =
  /\b(?:where|and)\s+(?:\w+\.)?\w*token\w*\s*=\s*(?:\$\d|\?|%s|:\w)|\.\w*token\w*\s*==\s*\w|\bwhere\s*:\s*\{\s*\w*token\w*\s*[:,}]|\.eq\(\s*['"]\w*token\w*['"]|\bfind(?:One\w*|_one\w*)\(\s*\{\s*['"]?\w*token\w*|\beq\(\s*\w+\.\w*token\w*\s*,/i;
const LINK_IS_OVER = /\b4(?:00|01|03|04|10)\b|expired|\binvalid\b/i;

const findsToken = (text: string): boolean => FINDS_TOKEN.test(text);

/** Does the caller hand in a token from a link, which is looked up and refused when it is unknown? Then the token is the proof. */
export const spendsToken = (graph: ProjectGraph, file: string, code: string): boolean => /token/i.test(code) && LINK_IS_OVER.test(code) && (findsToken(code) || reaches(graph, file, code, findsToken, 1));

// ---------------------------------------------------------------------------
// Data about people
// ---------------------------------------------------------------------------

/** Ways to reach somebody, which shops and offices publish as well. */
const CONTACT = /\b(?:e_?mail|phone(?:_?number)?|street_?address|(?:contact|public|info|office|reception|support|booking|general)_?(?:e_?mail|phone|address))\b/i;
/** Columns about one person, whatever table they are in. */
const PRIVATE_SNAKE = /\b(?:date_of_birth|birth_?date|dob|ssn|passport\w*|salary|password_?hash|resume_?url|(?:home|shipping|billing|delivery)_?address|(?!(?:contact|public|info|office|reception|support|booking|general|street|ip|mac|web|wallet|contract|server|from|reply|send|by|is|has|valid|verify|branch|store|shop|venue|company)_)[a-z\d]+(?:_[a-z\d]+){0,3}_(?:e_?mail|phone(?:_number)?|address))\b/i;
const PRIVATE_CAMEL = /\b(?:dateOfBirth|(?!(?:contact|public|info|office|reception|support|booking|general|street|ip|mac|web|wallet|contract|server|remote|base|from|reply|send|notify|by|is|has|valid|validate|verify|check|parse|format|normali[sz]e|branch|store|shop|venue|company)(?=[A-Z]))[a-z]\w{0,40}?(?:Email|Phone|PhoneNumber|Address))\b/;
/** Names of people who did not ask to be listed. Authors, speakers and staff are often shown on purpose. */
const FULL_NAME = /\b(?:full|first|last|sur|maiden)_?name\b/i;
const PRIVATE_NAME = /\b(?:guest|customer|patient|recipient|resident|passenger|student|pupil|tenant|visitor|applicant|donor|child)_?name\b/i;
const SHOWN = /^(?:reviews?|testimonials?|ratings?|comments?|posts?|articles?|leaderboards?|scores?)$/;
/** Lists of people that no one publishes. */
const PRIVATE_LIST = /^(?:customers?|patients?|residents?|students?|pupils?|applicants?|candidates?|subscribers?|passengers?|donors?|guests?|recipients?|employees?)$/;
const PRIVATE_WHEN_NAMED = /^(?:tenants?|visitors?|callers?|attendees?|participants?|child|children|leads?|volunteers?|clients?|parents?|contacts?|users?)$/;
const PLACE = /^(?:homes?|branch|branches|stores?|shops?|offices?|venues?|locations?|clinics?|hospitals?|hotels?|schools?|depots?|stations?|restaurants?|warehouses?|garages?|pharmacy|pharmacies|library|libraries|museums?|gyms?|salons?|places?|outlets?|campus|campuses|centers?|centres?|departments?)$/;

const WHOLE_PERSON = /\.(?:users?|customers?|patients?|employees?|contacts?)\s*\.\s*find(?:Many|First)\b|\b(?:User|Customer|Patient|Employee|Contact)\.(?:query|objects)\b|\bselect\(\s*(?:User|Customer|Patient|Employee|Contact)\b/;
const CLOUD_PEOPLE = /(?:TableName\s*:\s*|Table\(\s*|container\(\s*|collection\(\s*)[`'"][\w-]*(?:users?|customers?|patients?|employees?|members?|contacts?|orders|payments|invoices)\b/i;
const TABLE = /\b[fF][rR][oO][mM]\s+["'`[]?(?:\w+["'`\]]?\.["'`[]?)?([A-Za-z_]\w*)|\b[jJ][oO][iI][nN]\s+["'`[]?(?:\w+["'`\]]?\.["'`[]?)?([A-Za-z_]\w*)|\b(?:prisma|db|tx|database)\s*\.\s*([A-Za-z_]\w*)\s*\.\s*find\w*|(?<![\w$.])([A-Z]\w+)\s*\.\s*(?:find\w*|objects|query)\b|\bselect\(\s*([A-Z]\w+)\s*[.,)]|(?<![\w$.])([A-Z]\w+)\.(?:e_?mail|phone\w*|(?:street_)?address)\b|\.\s*query\(\s*([A-Z]\w+)|\.from\(\s*['"`]?(\w+)['"`]?\s*\)|\b(?:TableName\s*:\s*|[cC]ollection\(\s*)[`'"]?(?:\w+\.)?([\w-]+)/g;

/** The last word of every table that is read: `care_homes` and `CareHome` are `homes` and `home`. */
const tablesIn = (text: string): string[] => [...text.replace(/^[ \t]*(?:import|from)\b[^\n]*|\}\s*from\s*['"][^'"\n]*['"]/gm, ' ').matchAll(TABLE)].map((m) => words(m.slice(1).find(Boolean)!).pop() ?? '').filter(Boolean);

const personField = (text: string): boolean => CONTACT.test(text) || PRIVATE_SNAKE.test(text) || PRIVATE_CAMEL.test(text) || FULL_NAME.test(text) || PRIVATE_NAME.test(text);

/** Does code that reads from a database read about people? */
export function aboutPeople(text: string): boolean {
  if (WHOLE_PERSON.test(text) || CLOUD_PEOPLE.test(text) || PRIVATE_SNAKE.test(text) || PRIVATE_CAMEL.test(text)) return true;
  const tables = tablesIn(text);
  if (CONTACT.test(text) && !(tables.length && tables.every((t) => PLACE.test(t)))) return true;
  if (PRIVATE_NAME.test(text) && !tables.some((t) => SHOWN.test(t))) return true;
  if (!tables.some((t) => PRIVATE_LIST.test(t))) return FULL_NAME.test(text) && tables.some((t) => PRIVATE_WHEN_NAMED.test(t));
  return FULL_NAME.test(text) || /\bSELECT\s+(?:DISTINCT\s+)?(?:\w+\.)?\*/i.test(text) || (tables.every((t) => PRIVATE_LIST.test(t)) && /\bSELECT\b[^;]{0,300}?\bname\b[^;]{0,300}?\bFROM\b/i.test(text)) || (/\bfind(?:Many|First|All)?\s*\(/.test(text) && !/\bselect\s*:|\.select\s*\(/.test(text));
}

// ---------------------------------------------------------------------------
// Work that is done by a function the handler calls
// ---------------------------------------------------------------------------

interface Called {
  unit: Unit;
  name: string;
  args: string;
  /** Where the call starts and ends in the code. */
  at: number;
  end: number;
}

const CALL = /(?<![\w$.])((?:[A-Za-z_$][\w$]*\s*\??\.\s*){0,4})([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\(/g;

/** The calls that go to a function of this project. */
function* callsIn(graph: ProjectGraph, file: string, text: string): Generator<Called> {
  if (text.length > 60_000) return;
  for (const m of text.matchAll(CALL)) {
    const unit = flowOf(graph).resolve(file, m[2]!, m[1]!.replace(/[\s?]/g, '').replace(/\.$/, ''));
    if (!unit || (unit.file === file && text.includes(unit.text))) continue;
    const open = m.index + m[0].length - 1;
    const args = insideParens(text, open);
    yield { unit, name: m[2]!, args, at: m.index, end: open + args.length + 2 };
  }
}

/** A function and what it calls, as one text. */
function chain(graph: ProjectGraph, u: Unit, depth = 2, seen = new Set<Unit>()): Unit[] {
  if (seen.has(u) || seen.size > 40) return [];
  seen.add(u);
  return [u, ...(depth ? [...callsIn(graph, u.file, u.text)].flatMap((c) => chain(graph, c.unit, depth - 1, seen)) : [])];
}

const JS_CHANGE = /\.(?:update|upsert|delete|destroy|(?:update|delete)Many|(?:update|delete|replace)One|bulkWrite|findByIdAnd\w+|findOneAnd\w+)\s*\(|\b(?:UPDATE\s+[\w."`]+\s+SET|DELETE\s+FROM)\b|\b(?:Update|Delete)(?:Item|Object|Objects)?Command\s*\(|\.(?:updateItem|deleteItem)\s*\(|\bunlink\s*\(/i;
const PY_CHANGE = /(?:session|db)\.delete\(|\.(?:update_one|update_many|delete_one|delete_many|replace_one|update_item|delete_item|delete_object)\(|\.objects\.[^\n]{0,120}\.(?:update|delete)\(|\b(?:UPDATE\s+[\w."`]+\s+SET|DELETE\s+FROM)\b/i;

/** Does it change or remove something that was there before? New rows do not count: many forms are open on purpose. */
function changesWhatIsThere(u: Unit): boolean {
  // `SET views = views + 1` only counts.
  const text = u.text.replace(/\bUPDATE\s+[\w."`]+\s+SET\s+(\w+)\s*=\s*(?:COALESCE\(\s*)?\1\b/gi, ' ');
  if (u.lang === 'py') return PY_CHANGE.test(text) || (/^[ \t]+\w+\.\w+[ \t]*=(?!=)/m.test(text) && /\.(?:commit|save)\(/.test(text));
  return JS_CHANGE.test(text.replace(NOT_STORED, '_('));
}

/** Work that visitors do without an account, and work that only keeps count. */
const SMALL = new Set('limit limiter attempt attempts throttle quota count counter increment log logger audit track metric metrics stats cache session refresh seen visit view views touch heartbeat hit redeem confirm verify subscribe unsubscribe like likes vote votes poll cart basket checkout wishlist rating rsvp survey quiz feedback'.split(' '));
export const smallWork = (name: string): boolean => words(name).some((w) => SMALL.has(w));

/** Names that stand for the database or the settings, and not for something the caller sent. */
const NOT_FROM_CALLER = /^(?:db|pool|client|prisma|tx|trx|conn|connection|session|env|process|config|settings|logger|log|null|undefined|true|false|None|True|False|await|new|self|this|res|response)$/;
const givesInput = (args: string): boolean => [...args.replace(/'[^'\n]*'|"[^"\n]*"/g, ' ').matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*/g)].some((m) => !NOT_FROM_CALLER.test(m[0]));

/** Does the handler let a service change what is there, with something the caller sent? */
export function changesThroughHelper(graph: ProjectGraph, file: string, text: string): boolean {
  if (provesItself(text)) return false;
  for (const c of callsIn(graph, file, text)) {
    if (smallWork(c.name) || !givesInput(c.args)) continue;
    const all = chain(graph, c.unit).filter((u) => !smallWork(u.name ?? ''));
    if (all.some(changesWhatIsThere) && !all.some((u) => provesItself(u.text))) return true;
  }
  return false;
}

/** What code answers with: after `return`, in `res.json(…)`, and the value of a short arrow function. */
function answers(text: string, py: boolean): Array<{ at: number; text: string }> {
  const out: Array<{ at: number; text: string }> = [];
  for (const m of text.matchAll(py ? /\breturn\b[ \t]*(?=\S)/g : /\breturn\b[ \t]*(?=\S)|=>\s*(?=[^\s{])|\b(?:res|response|reply)\s*\.\s*(?:(?:status|code|type|set)\s*\([^()]*\)\s*\.\s*){0,2}(?:json|send|render|end)\s*(?=\()/g)) {
    const at = m.index + m[0].length;
    out.push({ at, text: /(?:json|send|render|end)\s*$/.test(m[0]) ? `(${insideParens(text, at)})` : readExpr(text, at, py ? 'py' : 'js') });
  }
  return out;
}

const MEASURED = String.raw`(?!\s*\??\.\s*(?:length|size|count|rowCount|some|every|includes|reduce|findIndex)\b)`;
const ONE_VALUE = /(?:\.|_|\b)(?:id|\w+Id|count|total|length|size|rowCount|token|ok|status)\s*;?\s*$|[!=<>]==?[^>]|^\s*(?:true|false|null|None|undefined|!|\d|len\()|\bBoolean\(/;

/** Does this answer hold the rows that `name` stands for, with what it says about people? */
function holds(answer: string, name: string): boolean {
  if (!new RegExp(`(?<![\\w$.'"])${name.replace(/\$/g, '\\$')}(?![\\w$'"])(?!\\s*:)${MEASURED}`).test(answer) || new RegExp(`\\blen\\(\\s*${name.replace(/\$/g, '\\$')}\\b`).test(answer)) return false;
  // `guests.map((g) => ({ seat: g.seat }))` picks the harmless fields.
  const picks = new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}\\b[^;]{0,200}\\.map\\s*\\([^;]*\\{|\\bin\\s+${name.replace(/\$/g, '\\$')}\\b`).test(answer);
  return !picks || personField(answer) || /\.\.\.|\*\*/.test(answer);
}

/** Does a function give back rows, and not only a number, an id or yes and no? */
function givesRows(u: Unit): boolean {
  return answers(u.text, u.lang === 'py').some(({ text }) => !ONE_VALUE.test(text) && !(/^\(?\s*\{/.test(text) && !/\.\.\.|\brows\b|\bitems\b/i.test(text) && !personField(text)));
}

/** Does the handler answer with people's data that a service looks up? */
export function handsOutPeople(graph: ProjectGraph, file: string, text: string, py: boolean): boolean {
  if (provesItself(text)) return false;
  let said: ReturnType<typeof answers> | undefined;
  for (const c of callsIn(graph, file, text)) {
    if (!c.unit.name || !givesRows(c.unit)) continue;
    const all = chain(graph, c.unit);
    if (!all.some((u) => readsData(u.text, py)) || !aboutPeople(all.map((u) => u.text).join('\n')) || all.some((u) => provesItself(u.text))) continue;
    said ??= answers(text, py);
    const after = text.slice(c.end, c.end + 40);
    if (said.some((a) => a.at <= c.at && a.at + a.text.length >= c.end) && !/^\s*\)?\s*\??\.\s*(?:length|size|count)\b/.test(after)) return true;
    // `const guests = await guestsOf(id)`, and then an answer with `guests` in it
    const before = text.slice(Math.max(0, c.at - 400), c.at);
    const set = py ? /(?:^|\n)[ \t]*(\w+)\s*=\s*(?:await\s+)?$/.exec(before) : /\b(?:const|let|var)\s+(\{[^{}]*\}|[\w$]+)\s*(?::[^=\n]+)?=\s*(?:await\s+)?$/.exec(before);
    const list = set ? null : /\b(?:const|let|var)\s+\[([^\]]*)\]\s*=\s*await\s+Promise\.all\(\s*\[([^;]*)$/.exec(before);
    const names = set ? [...set[1]!.matchAll(/[\w$]+(?=\s*(?:[,}]|$))/g)].map((m) => m[0]) : list ? [splitArgs(list[1]!)[splitArgs(list[2]!).length - 1]?.trim() ?? ''].filter((n) => /^[\w$]+$/.test(n)) : [];
    for (const name of names) if (said.some((a) => a.at > c.end && holds(a.text, name))) return true;
  }
  return false;
}

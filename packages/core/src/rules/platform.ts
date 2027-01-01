// Backends that the browser talks to directly, where a few lines of rules are the only protection:
// Firebase security rules, Supabase storage buckets, and database functions anyone can call.
import { insideParens, lineAt, maskComments, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import type { Finding, Severity } from '../types.js';
import { isBundle, isTestFile } from '../util.js';
import { cloudFiles, openPolicies } from './cloudstorage.js';
import { finding, type Rule } from './rule.js';
import { tableColumns } from './sql.js';

/** Collections that hold something about a person or a payment. */
const PERSONAL = /user|profile|account|customer|client|member|patient|student|employee|order|payment|invoice|transaction|message|chat|conversation|notification|session|token|secret|admin|lead|contact|booking|appointment|health|medical|document|address|subscription|kyc|identity|passport|private|receipt|wallet|payout|salary|prescription/i;
/** Profiles that exist to be seen: sellers, shops, authors. */
const MEANT_TO_BE_SEEN = /public|seller|vendor|shop|store|author|creator|artist|instructor/i;

// ---------------------------------------------------------------------------
// firebase-open
// ---------------------------------------------------------------------------

type Openness = 'open' | 'dated' | 'signed-in';

function openness(condition: string | undefined): Openness | undefined {
  const c = (condition ?? 'true').replace(/\s+/g, ' ').trim().replace(/^\((.*)\)$/, '$1').trim();
  if (c === 'true') return 'open';
  if (/^request\.time\s*<\s*timestamp\.date\([^)]*\)$/.test(c) || /^now\s*<\s*\d+$/.test(c)) return 'dated';
  if (/^(?:request\.)?auth(?:\.uid)?\s*!==?\s*null$/.test(c)) return 'signed-in';
  return undefined;
}

const WHO: Record<Openness, string> = {
  open: 'Anyone on the internet can',
  dated: 'Until the date in this test rule passes, anyone on the internet can',
  'signed-in': 'Anyone who signs up can',
};

interface Allow {
  at: number;
  path: string;
  ops: string[];
  condition: string | undefined;
}

/** Conditions often sit in functions (`isUser(uid)`): put what they return in place of the call. */
function withFunctions(text: string): (condition: string) => string {
  const functions = [...text.matchAll(/\bfunction\s+(\w+)\s*\(([^)]*)\)\s*\{\s*((?:let\s[^;]*;\s*)*)return\s+([^;]*);?\s*\}/g)].map((m) => ({ name: m[1]!, params: m[2]!.split(',').map((p) => p.trim()).filter(Boolean), body: `${m[3]} ${m[4]}`.trim() }));
  return (condition) => {
    let out = condition;
    for (let depth = 0; depth < 4 && out.length < 5_000; depth++) {
      const before = out;
      for (const f of functions)
        out = out.replace(new RegExp(`(?<![\\w.])${f.name}\\(([^()]*(?:\\([^()]*\\)[^()]*)*)\\)`, 'g'), (_m, args: string) => {
          const given = splitArgs(args);
          return `(${f.params.reduce((b, p, i) => b.replace(new RegExp(`(?<![\\w.])${p}\\b`, 'g'), () => (given[i] ?? '').trim()), f.body)})`;
        });
      if (out === before) break;
    }
    return out;
  };
}

/** Every `allow` in a .rules file. */
function allows(text: string): Allow[] {
  const resolve = withFunctions(text);
  const out: Allow[] = [];
  const stack: string[] = [];
  for (const m of text.matchAll(/\bmatch\s+(\/(?:\{[^}]*\}|[^\s{])*)\s*\{|\ballow\s+([\w\s,]+?)\s*(?::\s*if\s+([^;]*))?;|\{|\}/g)) {
    if (m[1] !== undefined) stack.push(m[1]);
    else if (m[2] !== undefined) {
      out.push({ at: m.index, path: stack.join('').replace(/^\/databases\/\{[^}]*\}\/documents|^\/b\/\{[^}]*\}\/o/, '') || '/', ops: m[2].split(',').map((o) => o.trim()), condition: m[3] === undefined ? undefined : resolve(m[3]) });
    } else if (m[0] === '{') stack.push('');
    else stack.pop();
  }
  return out;
}

const POWER_FIELD = /\bdata\s*(?:\.\s*|\[\s*['"]|\.get\(\s*['"])((?:user)?roles?|userRole|is_?(?:admin|premium|pro|verified|staff|moderator)|admin|permissions|(?:\w*?[_a-z])?(?:[pP]lan|[tT]ier)|credits?|\w*[bB]alance|subscription\w*)\b/g;

/** Firestore: people may change their own user record, which also says what they are allowed to do. */
export function ownRecordRules(graph: ProjectGraph): Array<{ file: string; line: number; collection: string; fields: string[] }> {
  const out: Array<{ file: string; line: number; collection: string; fields: string[] }> = [];
  for (const rel of graph.files.keys()) {
    if (!/\.rules$/.test(rel)) continue;
    const raw = graph.read(rel);
    if (!/service\s+cloud\.firestore/.test(raw)) continue;
    const text = raw.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (s) => s.replace(/[^\n]/g, ' '));
    const every = allows(text);
    for (const a of every) {
      const collection = a.path.split('/').filter((s) => s && !s.startsWith('{')).at(-1) ?? '';
      if (!/^(?:users?|accounts?|members?|profiles?|customers?|user_?profiles?)$/i.test(collection) || !a.ops.some((o) => o === 'write' || o === 'update')) continue;
      const c = a.condition ?? '';
      if (!/request\.auth\.uid\s*==|==\s*request\.auth\.uid/.test(c) || /affectedKeys|hasOnly|hasAny|hasAll|request\.resource\.data/.test(c)) continue;
      // Which fields decide something: the rules say so, or the code that works with this collection does.
      const said = new Set([...text.matchAll(POWER_FIELD)].map((m) => m[1]!));
      for (const [file, x] of graph.files) {
        if (said.size || !['ts', 'tsx', 'js', 'py'].includes(x.lang) || isTestFile(file)) continue;
        for (const m of graph.read(file).matchAll(new RegExp(`(?:collection\\(\\s*|doc\\([^()\\n]*,\\s*)['"\`]${collection}\\b`, 'g')))
          for (const p of graph.read(file).slice(m.index, m.index + 500).matchAll(/(?<![\w$])((?:user_?)?role|is_?(?:admin|premium|pro|verified|staff)|isPro|plan|tier|credits|wallet\w*|balance\w*|\w+Balance|subscription\w*|(?:pass|premium|paid|pro|member)Until)\s*(?::|\?|\)|===?|\.(?!\w*\())/g)) said.add(p[1]!);
      }
      const fields = [...said];
      // Checked when the record is made, forgotten when it is changed.
      const checkedOnce = every.some((o) => o.path === a.path && o !== a && o.ops.includes('create') && /hasOnly|request\.resource\.data/.test(o.condition ?? ''));
      if (!fields.length && !checkedOnce) continue;
      out.push({ file: rel, line: lineAt(text, a.at), collection, fields });
    }
  }
  return out;
}

export const firebaseOpen: Rule = {
  id: 'firebase-open',
  family: 'security',
  severity: 'critical',
  title: 'Firebase rules that let anyone in',
  description: 'With Firebase the browser talks to the database directly, so the security rules are the only lock. Test-mode rules and `if true` leave everything open.',
  run({ graph }) {
    const out: Finding[] = [];
    const fix = 'Tie each record to its owner: `allow read, write: if request.auth != null && request.auth.uid == resource.data.ownerId;` (and check `request.resource.data` on create). Test it with the Firebase emulator before you deploy.';
    for (const rel of graph.files.keys()) {
      if (/\.rules$/.test(rel)) {
        const raw = graph.read(rel);
        if (!/service\s+(?:cloud\.firestore|firebase\.storage)/.test(raw)) continue;
        const storage = /service\s+firebase\.storage/.test(raw);
        const text = raw.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (s) => s.replace(/[^\n]/g, ' '));
        for (const a of allows(text)) {
          const how = openness(a.condition);
          if (!how) continue;
          const everything = /=\*\*\}/.test(a.path);
          const collection = a.path.split('/').filter((s) => s && !s.startsWith('{')).at(-1) ?? '';
          const changes = a.ops.some((o) => /^(?:write|update|delete)$/.test(o));
          const creates = a.ops.includes('create');
          const reads = a.ops.some((o) => /^(?:read|get|list)$/.test(o));
          const personal = (PERSONAL.test(collection) || (storage && PRIVATE_FILES.test(collection.replace(/[-_]/g, ' ')))) && !MEANT_TO_BE_SEEN.test(collection);
          let severity: Severity | undefined;
          if (how === 'signed-in') {
            if (everything && a.path.split('/').filter(Boolean).length === 1 && (changes || (reads && !storage))) severity = 'high';
            else if (personal && changes) severity = 'high';
            else if (personal && reads) severity = 'medium';
          } else if (changes) severity = 'critical';
          else if (reads && (everything ? !storage : personal)) severity = 'high';
          else if (creates && everything) severity = 'high';
          if (!severity) continue;
          const verb = [reads ? 'read' : '', changes ? 'change or delete' : creates ? 'add' : ''].filter(Boolean).join(', ').replace(', ', ' and ');
          const what = everything && !collection ? (storage ? 'every file in your storage' : 'your whole database') : `everything in ${collection || a.path}`;
          out.push(finding(this, rel, lineAt(text, a.at), `${WHO[how]} ${verb} ${what}.`, fix, severity));
        }
      } else if (/(^|\/)database\.rules(?:\.\w+)?\.json$/.test(rel)) {
        const text = graph.read(rel);
        for (const m of text.matchAll(/"\.(read|write)"\s*:\s*(?:(true)\b|"([^"]*)")/g)) {
          const how = openness(m[2] ?? m[3]);
          if (!how) continue;
          const before = text.slice(0, m.index).replace(/"(?:\\.|[^"\\])*"/g, '');
          const depth = (before.match(/\{/g) ?? []).length - (before.match(/\}/g) ?? []).length;
          const key = /"([^".$][^"]*)"\s*:\s*\{[^{}]*$/.exec(text.slice(0, m.index))?.[1] ?? '';
          const root = depth <= 2;
          if (!root && (how === 'signed-in' || (m[1] === 'read' && !PERSONAL.test(key)))) continue;
          out.push(finding(this, rel, lineAt(text, m.index), `${WHO[how]} ${m[1] === 'read' ? 'read' : 'change or delete'} ${root ? 'your whole database' : `everything in ${key}`}.`, 'Remove the rule at the top level and give each path its own, tied to the owner: `".read": "auth != null && auth.uid === $uid"`.', how === 'signed-in' ? 'high' : m[1] === 'write' ? 'critical' : 'high'));
        }
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// public-bucket
// ---------------------------------------------------------------------------

/** Names of buckets whose files are clearly not meant for everyone. */
export const PRIVATE_FILES = /progress|before.?after|diary|journal|x-?rays?\b|\bscans?\b|\bproofs?\b|referral|recording|document|invoice|receipt|contract|passport|licen[cs]e|identity|\bids?\b|kyc|verification|medical|health|patient|prescription|resume|\bcvs?\b|private|confidential|payslip|salary|tax|statement|message|attachment|backup|export|report|signature|selfie|incident|accident|injur|homework|coursework|submission|insurance|payroll|\bclaims?\b|evidence|complaint|ultrasound/i;

/** Files that are made to be shown. */
export const SHOWN = /avatar|public|showcase|gallery|post|cover|banner|logo|thumb|product|listing|media|feed|asset|brand|blog/i;

export const words = (s: string) => s.replace(/\.(?:id|arn|bucket)\b/gi, ' ').replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[-_/.:]/g, ' ');
export const PRIVATE_FIX = 'Keep the bucket private with “Block public access” on, and hand out links that expire (`generate_presigned_url`, `getSignedUrl`) after checking who is asking.';

/** Statements of a bucket policy that let everyone read, in code, JSON, YAML or Terraform, with what they are about. */
function* openStatements(text: string): Generator<{ at: number; about: string }> {
  for (const m of text.matchAll(/["']?Principal["']?\s*[:=]\s*(?:"\*"|'\*'|\*(?=\s)|\{\s*["']?AWS["']?\s*[:=]\s*\[?\s*["']\*["'])/g)) {
    let open = -1;
    for (let i = m.index - 1, depth = 0; i >= Math.max(0, m.index - 1500); i--) {
      if (text[i] === '}') depth++;
      else if (text[i] === '{' && depth-- === 0) {
        open = i;
        break;
      }
    }
    let statement = open >= 0 ? insideParens(text, open) : '';
    if (!/\bEffect\b/.test(statement)) {
      // YAML written over several lines: from the `- ` of this item to the next line that is indented less.
      const before = text.slice(0, m.index).split('\n');
      const from = before.findLastIndex((l) => /^\s*-\s/.test(l));
      if (from < 0 || before.length - from > 15) continue;
      const indent = /^\s*/.exec(before[from]!)![0].length;
      const lines = text.split('\n').slice(from);
      const stop = lines.findIndex((l, i) => i > 0 && l.trim() && /^\s*/.exec(l)![0].length <= indent);
      statement = lines.slice(0, stop < 0 ? 15 : stop).join('\n');
    }
    if (!/\bEffect["']?\s*[:=]\s*["']?Allow\b/.test(statement) || /\bCondition\b/.test(statement) || !/s3:(?:GetObject|Get\*|\*)|["']\*["']\s*$/.test(statement)) continue;
    const named = [...statement.matchAll(/["']?(?:Resource|Sid)["']?\s*[:=]\s*([^\n]+?)(?=,\s*["']?[A-Z]\w+["']?\s*[:=]|\n|$)/g)].map((x) => x[1]!);
    const above = text.slice(Math.max(0, m.index - 1200), m.index);
    const holder = [...above.matchAll(/\bdef\s+(\w+)|\bfunction\s+([\w$]+)|\bconst\s+([\w$]+)\s*=|^ {2}(\w+):\s*$|\bresource\s+"\w+"\s+"([\w-]+)"/gm)].at(-1);
    yield { at: m.index, about: words([...named, holder?.slice(1).find(Boolean) ?? ''].join(' ').replace(/arn:aws:s3:::/g, '')) };
  }
}

export const publicBucket: Rule = {
  id: 'public-bucket',
  family: 'security',
  severity: 'high',
  title: 'File storage open to everyone',
  description: 'A public bucket serves every file to anyone with the link, and a storage policy that only names the bucket lets anyone upload, overwrite or delete.',
  run({ graph }) {
    const out: Finding[] = [];
    const buckets = new Map<string, { file: string; line: number; isPublic: boolean }>();
    const policies = new Map<string, Finding>();
    const owned = new Map<string, { bucket: string; reads: boolean }>();
    const shared = new Map<string, { bucket: string; finding: Finding }>();
    const sql = [...graph.files.values()].filter((f) => f.lang === 'sql').sort((a, b) => (a.path < b.path ? -1 : 1));
    for (const f of sql) {
      const raw = graph.read(f.path);
      if (!/\bstorage\s*\.\s*(?:buckets|objects)\b/i.test(raw)) continue;
      const text = maskComments(raw, 'sql');
      const steps = /insert\s+into\s+storage\.buckets\s*\(([^)]*)\)\s*values\s*([^;]*);|update\s+storage\.buckets\s+set\s+([^;]*?)\bpublic\s*=\s*(true|false)([^;]*);|drop\s+policy\s+(?:if\s+exists\s+)?("[^"]+"|\w+)\s+on\s+storage\.objects|create\s+policy\s+("[^"]+"|\w+)\s+on\s+storage\.objects\b([^;]*);/gi;
      for (const m of text.matchAll(steps)) {
        const line = lineAt(text, m.index);
        if (m[1] !== undefined) {
          const columns = m[1].split(',').map((c) => c.trim().replace(/"/g, '').toLowerCase());
          const open = columns.indexOf('public');
          for (const t of m[2]!.matchAll(/\(((?:[^()']|'[^']*'|\([^()]*\))*)\)/g)) {
            const values = splitArgs(t[1]!).map((v) => v.trim());
            const name = (values[Math.max(0, columns.indexOf('id'))] ?? '').replace(/^'|'$/g, '');
            if (name && open >= 0) buckets.set(name, { file: f.path, line: lineAt(text, m.index + m[0].indexOf(t[0])), isPublic: /^true$/i.test(values[open] ?? '') });
          }
        } else if (m[4] !== undefined) {
          for (const [name, b] of buckets) if (new RegExp(`'${name.replace(/[^\w-]/g, '.')}'`).test(m[5]!) || !/\bwhere\b/i.test(m[5]!)) Object.assign(b, { isPublic: /true/i.test(m[4]), file: f.path, line });
        } else if (m[6] !== undefined) {
          const gone = m[6].replace(/"/g, '');
          for (const list of [policies, shared]) list.delete(gone);
          for (const k of [...owned.keys()]) if (k.startsWith(`${gone}|`)) owned.delete(k);
        }
        else {
          const body = m[8]!;
          const name = m[7]!.replace(/"/g, '');
          const cmd = (/\bfor\s+(select|insert|update|delete|all)\b/i.exec(body)?.[1] ?? 'all').toLowerCase();
          const roles = /\bto\s+([\w\s,]+?)\s*(?=\busing\b|\bwith\b|$)/i.exec(body)?.[1]?.toLowerCase() ?? 'public';
          // `bucket_id = 'a'` or `bucket_id in ('a', 'b')`; of several, the most private one counts.
          const named = [...(/bucket_id\s*(?:=|in\s*\()\s*((?:'[^']+'\s*,?\s*)+)/i.exec(body)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((x) => x[1]!);
          const bucket = named.find((n) => PRIVATE_FILES.test(n.replace(/[-_]/g, ' '))) ?? named[0] ?? '';
          const rest = body.replace(/\bfor\s+\w+|\bto\s+[\w\s,]+?(?=\busing\b|\bwith\b|$)|\bas\s+permissive\b|\busing\b|\bwith\s+check\b|bucket_id\s*(?:=\s*'[^']*'(?:::\w+)?|in\s*\([^()]*\))|\band\b|\btrue\b|[()\s]/gi, '');
          for (const list of [policies, shared]) list.delete(name);
          if (/\bauth\s*\.\s*uid\s*\(/i.test(body)) for (const n of named) owned.set(`${name}|${n}`, { bucket: n, reads: cmd === 'select' || cmd === 'all' });
          if (!bucket || rest || /service_role/.test(roles)) continue;
          const anyone = !/\bauthenticated\b/.test(roles) || /\b(?:anon|public)\b/.test(roles);
          const who = anyone ? 'Anyone on the internet can' : 'Any signed-in user can';
          const own = "Add the owner to the condition: `and (storage.foldername(name))[1] = auth.uid()::text`, store each user's files under a folder named after their id, and limit the policy to `authenticated`.";
          if (cmd === 'select') {
            if (!PRIVATE_FILES.test(bucket.replace(/[-_]/g, ' '))) shared.set(name, { bucket, finding: finding(this, f.path, line, `${who} read every file in the "${bucket}" bucket, though each file belongs to the person who uploaded it.`, own, 'medium') });
            else policies.set(name, finding(this, f.path, line, `${who} list and read every file in the "${bucket}" bucket.`, own, anyone ? 'high' : 'medium'));
          } else if (cmd === 'insert') {
            if (anyone) policies.set(name, finding(this, f.path, line, `${who} upload files to the "${bucket}" bucket, at your cost and under your name.`, own, 'high'));
          } else policies.set(name, finding(this, f.path, line, `${who} ${cmd === 'delete' ? 'delete' : cmd === 'update' ? 'overwrite' : 'overwrite or delete'} other people’s files in the "${bucket}" bucket.`, own, anyone ? 'high' : 'medium'));
        }
      }
    }
    // A private bucket with files per person, and a policy that shows them to everyone all the same.
    for (const s of shared.values()) if (buckets.get(s.bucket)?.isPublic === false && !SHOWN.test(s.bucket) && [...owned.values()].some((o) => o.bucket === s.bucket)) out.push(s.finding);
    for (const [name, b] of buckets)
      if (b.isPublic && (PRIVATE_FILES.test(name.replace(/[-_]/g, ' ')) || (!SHOWN.test(name) && [...owned.values()].some((o) => o.bucket === name && o.reads))))
        out.push(finding(this, b.file, b.line, `The bucket "${name}" is public, so anyone who gets or guesses a link can open its files without signing in.`, 'Make it private (`public = false`) and hand out short-lived links with `createSignedUrl(path, 60)`.'));
    out.push(...policies.values());
    // Amazon S3 and the like: a private bucket or file that is made public.
    for (const [rel, f] of graph.files) {
      if (!['ts', 'tsx', 'js', 'py'].includes(f.lang) || isTestFile(rel)) continue;
      const raw = graph.read(rel);
      if (!/public-read|["']?Principal["']?\s*:/.test(raw)) continue;
      const text = maskComments(raw, f.lang);
      const forEveryone = /["']?Principal["']?\s*:\s*(?:["']\*["']|\{\s*["']?AWS["']?\s*:\s*\[?\s*["']\*["'])/.test(text);
      for (const m of text.matchAll(/\b(?:put_bucket_policy|put_bucket_acl|put_object_acl|put_object|upload_file|upload_fileobj|create_bucket|(?:PutBucketPolicy|PutBucketAcl|PutObjectAcl|PutObject|CreateBucket)Command|putBucketPolicy|putBucketAcl|putObject|upload)\s*\(/g)) {
        const args = insideParens(text, m.index + m[0].length - 1);
        const policy = /policy/i.test(m[0]);
        if (policy ? !forEveryone : !/["']public-read/.test(args)) continue;
        // `Bucket=DOCUMENTS`, with `DOCUMENTS = os.environ.get("…", "clinic-documents")` above
        const names = [...args.matchAll(/\b(?:Bucket|Key)["']?\s*[:=]\s*([^,\n})]+)/g)].map((x) => x[1]!.trim());
        const said = names.map((n) => `${n} ${/^\w+$/.test(n) ? (new RegExp(`(?:^|\\s)${n}\\s*(?::[^=\\n]+)?=(?!=)([^\\n]*)`).exec(text)?.[1] ?? '') : ''}`).join(' ');
        if (!PRIVATE_FILES.test(said.replace(/[-_/]/g, ' ')) || SHOWN.test(said)) continue;
        out.push(finding(this, rel, lineAt(text, m.index), 'Private files are made public here, so anyone who gets or guesses an address can open them without signing in.', 'Keep the bucket private with “Block public access” on, and hand out links that expire (`generate_presigned_url`, `getSignedUrl`) after checking who is asking.'));
      }
    }
    for (const [rel, f] of graph.files) {
      const infra = /\.(?:ya?ml|tf|json)$/.test(rel) && !/(^|\/)(?:package(?:-lock)?|tsconfig[\w.-]*|composer)\.json$|(^|\/)\.github\//.test(rel);
      if (!(infra || ['ts', 'tsx', 'js', 'py'].includes(f.lang)) || isTestFile(rel) || isBundle(f)) continue;
      const raw = graph.read(rel);
      if (!/Principal|public-read|PublicRead/.test(raw) || out.some((o) => o.file === rel)) continue;
      const text = infra ? raw.replace(/(^|\s)#[^\n]*/g, (s) => s.replace(/[^\n]/g, ' ')) : maskComments(raw, f.lang);
      const add = (at: number) => out.push(finding(this, rel, lineAt(text, at), 'Private files are made public here, so anyone who gets or guesses an address can open them without signing in.', PRIVATE_FIX));
      for (const s of openStatements(text)) if (PRIVATE_FILES.test(s.about) && !SHOWN.test(s.about)) add(s.at);
      if (infra) {
        for (const m of text.matchAll(/^[ \t]*AccessControl:\s*["']?PublicRead|^[ \t]*acl\s*=\s*"public-read/gm)) {
          const above = text.slice(0, m.index);
          const holder = [...above.matchAll(/^ {2}(\w+):\s*$|\bresource\s+"\w+"\s+"([\w-]+)"/gm)].at(-1);
          const about = words(`${holder?.[1] ?? holder?.[2] ?? ''} ${/(?:BucketName:|bucket\s*=)\s*([^\n]+)/.exec(text.slice(holder?.index ?? m.index, m.index + 400))?.[1] ?? ''}`);
          if (PRIVATE_FILES.test(about) && !SHOWN.test(about)) add(m.index);
        }
      } else if (f.lang === 'py') {
        // django-storages: `class DocumentStorage(S3Storage): default_acl = "public-read"`
        for (const m of text.matchAll(/^class\s+(\w+)\s*\([^)]*Storage[^)]*\)\s*:[^\n]*\n((?:[ \t]+[^\n]*\n?|[ \t]*\n)+)/gm)) {
          const acl = /\bdefault_acl\s*=\s*["']public-read/.exec(m[2]!);
          const about = words(`${m[1]} ${/\b(?:bucket_name|location)\s*=\s*([^\n]+)/.exec(m[2]!)?.[1] ?? ''}`);
          if (acl && PRIVATE_FILES.test(about) && !SHOWN.test(about)) add(m.index + m[0].indexOf(m[2]!) + acl.index);
        }
      }
    }
    for (const [rel, f] of graph.files) {
      if (!['ts', 'tsx', 'js'].includes(f.lang) || isTestFile(rel)) continue;
      const raw = graph.read(rel);
      if (!raw.includes('createBucket')) continue;
      const text = maskComments(raw, f.lang);
      for (const m of text.matchAll(/\.createBucket\s*\(/g)) {
        const [name = '', options = ''] = splitArgs(insideParens(text, m.index + m[0].length - 1));
        const bucket = /^\s*['"`]([^'"`]+)/.exec(name)?.[1] ?? '';
        if (/\bpublic\s*:\s*true\b/.test(options) && PRIVATE_FILES.test(bucket.replace(/[-_]/g, ' ')))
          out.push(finding(this, rel, lineAt(text, m.index), `The bucket "${bucket}" is created public, so anyone who gets or guesses a link can open its files without signing in.`, 'Create it with `public: false` and hand out short-lived links with `createSignedUrl(path, 60)`.'));
      }
    }
    out.push(...openPolicies(this, graph, out), ...cloudFiles(this, graph));
    return out;
  },
};

// ---------------------------------------------------------------------------
// open-function
// ---------------------------------------------------------------------------

const CALLER = /\bauth\s*\.\s*(?:uid|jwt|role)\s*\(|request\.jwt|\bcurrent_setting\s*\(/i;

export interface SqlFunction {
  file: string;
  line: number;
  bodyLine: number;
  /** What it returns, and its other attributes. */
  attributes: string;
  name: string;
  params: string;
  body: string;
  definer: boolean;
  trigger: boolean;
}

export function sqlFunctions(graph: ProjectGraph): { functions: Map<string, SqlFunction>; all: string } {
  const functions = new Map<string, SqlFunction>();
  let all = '';
  for (const f of [...graph.files.values()].filter((x) => x.lang === 'sql').sort((a, b) => (a.path < b.path ? -1 : 1))) {
    const text = maskComments(graph.read(f.path), 'sql');
    all += `\n${text}`;
    for (const m of text.matchAll(/\bcreate\s+(?:or\s+replace\s+)?function\s+([\w."]+)\s*\(/gi)) {
      const params = insideParens(text, m.index + m[0].length - 1);
      const after = text.slice(m.index + m[0].length + params.length + 1);
      const body = /(\$\w*\$)([\s\S]*?)\1([^;]*);/.exec(after);
      if (!body || /\bcreate\s+(?:or\s+replace\s+)?function\b/i.test(after.slice(0, body.index))) continue;
      const attributes = after.slice(0, body.index) + body[3]!;
      const full = m[1]!.replace(/"/g, '').toLowerCase();
      functions.set(full.replace(/^public\./, ''), { file: f.path, line: lineAt(text, m.index), bodyLine: lineAt(text, m.index + m[0].length + params.length + 1 + body.index), attributes, name: full, params, body: body[2]!, definer: /\bsecurity\s+definer\b/i.test(attributes), trigger: /\breturns\s+(?:event_)?trigger\b/i.test(attributes) });
    }
  }
  return { functions, all };
}

/** The signed-in are refused and everybody else gets in: somebody wrote the check the wrong way round. */
const BACKWARDS = /\bif\s+\(*\s*(?:(?:select\s+)?auth\.uid\(\)\s*\)*\s+is\s+not\s+null|(?:select\s+)?auth\.role\(\)\s*\)*\s*=\s*'authenticated')\s*\)*\s*then\s+raise\b/i;
const REFUSES_STRANGERS = /auth\.uid\(\)\s*\)*\s+is\s+null|auth\.role\(\)\s*\)*\s*(?:<>|!=|is\s+distinct\s+from)\s*'(?:authenticated|service_role)'|auth\.role\(\)\s*\)*\s*=\s*'anon'|\bnot\s+found\b|\bis\s+distinct\s+from\b|\bcoalesce\s*\(/i;

/** `if v_role <> 'admin' then raise`: for a stranger v_role is NULL, the comparison is NULL, and nothing is raised. */
function skippedForStrangers(body: string, functions: Map<string, SqlFunction>): { at: number; what: string } | undefined {
  if (REFUSES_STRANGERS.test(body) || /\binto\s+strict\b/i.test(body)) return undefined;
  // Variables filled from the caller's own row
  const names = new Set<string>();
  for (const m of body.matchAll(/\bselect\b([^;]*?)\binto\s+([\w,\s]+?)\s+from\b([^;]*);/gi)) {
    if (!/auth\.uid\(\)/i.test(m[3]!) || /\b(?:exists|count|bool_or|coalesce)\s*\(/i.test(m[1]!)) continue;
    for (const n of m[2]!.split(',')) names.add(n.trim().toLowerCase());
  }
  for (const m of body.matchAll(/\b(\w+)\s*:=\s*\(\s*select\b(?!\s*(?:exists|count|coalesce|bool_or))[^;]*auth\.uid\(\)[^;]*;/gi)) names.add(m[1]!.toLowerCase());
  for (const m of body.matchAll(/\bif\b([^;]*?)\bthen\s+raise\b/gi)) {
    const condition = m[1]!;
    for (const n of names) {
      if (new RegExp(`\\b${n}\\s+is\\s+null`, 'i').test(body)) return undefined;
      if (new RegExp(`^\\s*\\(*\\s*(?:${n}\\s*(?:<>|!=|not\\s+in\\b)|not\\s+${n}\\b)`, 'i').test(condition)) return { at: m.index, what: n };
    }
    // `if (select role from profiles where id = auth.uid()) <> 'admin'`
    if (/^\s*\(+\s*select\b(?!\s*(?:exists|count|coalesce|bool_or))[^;]*auth\.uid\(\)[^;]*\)\s*(?:<>|!=|not\s+in\b)/i.test(condition)) return { at: m.index, what: 'the value it looks up' };
    // `if not is_admin()`, where is_admin() returns a column and not `exists (…)`
    const helper = /^\s*\(*\s*not\s+\(*\s*(?:select\s+)?(?:public\.)?(\w+)\s*\([^()]*(?:\(\s*\))?[^()]*\)\s*\)*\s*$/i.exec(condition)?.[1];
    const inner = helper && functions.get(helper.toLowerCase())?.body;
    if (inner && /^\s*select\s+(?!exists|count|coalesce|bool_or|true|false)\(?\s*[\w."]+\s*(?:::\w+\s*)?(?:=\s*'[^']*'(?:::\w+)?|in\s*\([^)]*\))?\s*\)?\s+from\b[^;]*auth\.uid\(\)[^;]*;?\s*$/i.test(inner)) return { at: m.index, what: `${helper}()` };
  }
  return undefined;
}

const PERSONAL_COLUMN = /^(?:\w+_)?(?:e?mail|phone(?:_?number)?|mobile|address|street|date_of_birth|birth_?date|dob|ssn|passport\w*|national_id|iban|salary|income|medical\w*|diagnosis|notes?_private|password\w*|token|secret|api_key|stripe_\w+_id)$/i;

/** Personal columns in the rows that a function hands out. */
function handsOut(fn: SqlFunction, tables: Map<string, { columns: string[] }>): string[] {
  const list = /\breturns\s+table\s*\(([^)]*(?:\([^)]*\)[^)]*)*)\)/i.exec(fn.attributes)?.[1];
  const columns = list ? list.split(',').map((c) => c.trim().split(/\s+/)[0]!.replace(/"/g, '')) : [];
  const of = /\breturns\s+(?:setof\s+)?(?:public\.)?"?(\w+)"?/i.exec(fn.attributes)?.[1] ?? '';
  return [...new Set([...columns, ...(list ? [] : (tables.get(`public.${of.toLowerCase()}`)?.columns ?? []))])].filter((c) => PERSONAL_COLUMN.test(c));
}

export const openFunction: Rule = {
  id: 'open-function',
  family: 'security',
  severity: 'high',
  title: 'Database function that skips every policy',
  description: 'Supabase lets anyone call functions in the public schema through the API. A SECURITY DEFINER function ignores row-level security, so it has to check the caller itself.',
  run({ graph }) {
    if (!graph.isSupabase) return [];
    const out: Finding[] = [];
    const { functions, all } = sqlFunctions(graph);
    const tables = tableColumns(graph);
    for (const [key, fn] of functions) {
      if (!fn.definer || fn.trigger || key.includes('.')) continue;
      const change = /\b(update\s+(?!set\b)[\w."]+\s+(?:as\s+\w+\s+|\w+\s+)?set|delete\s+from|insert\s+into)\b/i.exec(fn.body);
      const shown = change ? [] : handsOut(fn, tables);
      if (!change && !shown.length) continue;
      // A token, code or key in the parameters is a proof of its own.
      if (/\b\w*(?:token|code|secret|key|signature)\w*\s+\w/i.test(fn.params)) continue;
      const asks = CALLER.test(fn.body) || [...fn.body.matchAll(/\b(?:public\.)?(\w+)\s*\(/g)].some((c) => CALLER.test(functions.get(c[1]!.toLowerCase())?.body ?? ''));
      const backwards = BACKWARDS.exec(fn.body);
      const wrongWay = backwards && !REFUSES_STRANGERS.test(fn.body) ? backwards.index : undefined;
      const skipped = wrongWay === undefined ? skippedForStrangers(fn.body, functions) : undefined;
      if (asks && wrongWay === undefined && !skipped) continue;
      if (new RegExp(`\\brevoke\\b[^;]*\\bon\\s+function\\s+(?:public\\.)?"?${key}"?\\b`, 'i').test(all) || /\brevoke\b[^;]*\bon\s+all\s+functions\s+in\s+schema\s+public\b/i.test(all)) continue;
      if (new RegExp(`\\bdrop\\s+function\\s+(?:if\\s+exists\\s+)?(?:public\\.)?"?${key}"?\\b(?![\\s\\S]*\\bfunction\\s+(?:public\\.)?"?${key}"?\\s*\\()`, 'i').test(all)) continue;
      if (wrongWay !== undefined || skipped) {
        const at = fn.bodyLine + fn.body.slice(0, wrongWay ?? skipped!.at).split('\n').length - 1;
        const does = change ? (/^delete/i.test(change[1]!) ? 'deletes' : 'changes') : 'returns';
        out.push(
          finding(
            this,
            fn.file,
            at,
            wrongWay !== undefined
              ? `The check in ${key}() is the wrong way round: it refuses people who are signed in and lets everybody else through, and then it ${does} data past every policy.`
              : `The check in ${key}() does nothing for people who are not signed in. For them ${skipped!.what} is NULL, a comparison with NULL is never true, and so nothing is raised. After it, the function ${does} data past every policy.`,
            "Refuse strangers first: `if auth.uid() is null then raise exception 'not signed in'; end if;`, and compare with `is distinct from` instead of `<>`, which treats NULL as a value.",
            wrongWay !== undefined ? 'critical' : 'high',
          ),
        );
        continue;
      }
      if (!change) {
        out.push(
          finding(
            this,
            fn.file,
            fn.line,
            `Anyone with the public anon key can call ${key}() and get ${shown.slice(0, 3).join(', ')} of other people, past every row-level security policy.`,
            `Return only the rows of the caller (\`where user_id = auth.uid()\`), leave these columns out, or close it: \`revoke execute on function public.${key} from public, anon, authenticated;\`.`,
          ),
        );
        continue;
      }
      const counter = /^\s*(?:begin)?\s*update\s+[\w."]+\s+set\s+(\w+)\s*=\s*(?:coalesce\(\s*)?\w*\.?\1[^;]*\+\s*1\b[^;]*;\s*(?:end;?)?\s*$/i.test(fn.body);
      out.push(
        finding(
          this,
          fn.file,
          fn.line,
          `Anyone with the public anon key can call ${key}() and it ${/^delete/i.test(change[1]!) ? 'deletes' : 'changes'} data without checking who is calling, past every row-level security policy.`,
          `Start the function with \`if auth.uid() is null then raise exception 'not signed in'; end if;\` and limit it to the caller's own rows. If only your server uses it: \`revoke execute on function public.${key} from public, anon, authenticated;\`.`,
          counter ? 'medium' : 'high',
        ),
      );
    }
    return out;
  },
};

// path-traversal in cloud storage. A bucket has no folders to break out of: the name of another person's file is enough
// to read, replace or delete it. So the question here is not "can it contain ../" but "who decides which file it is".
import { splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import type { Finding } from '../types.js';
import { isTestFile } from '../util.js';
import { isAdminPath } from './auth.js';
import { callsTo, eachUnit, expanded } from './calls.js';
import { closing, withoutStrings } from './expressions.js';
import { finding, type Rule } from './rule.js';
import type { Flow, Unit } from './taint.js';

type Op = 'write' | 'delete' | 'read' | 'link';
interface Sink {
  key: string;
  op: Op;
  line: number;
  /** Where the call starts, to look at the code before it. */
  at: number;
  /** The rest of the call: the bucket is in there. */
  around: string;
}

const HINT = /\bKey\b|blob|\.file\s*\(|createSignedUrl|\.storage\b|presigned|vercel\/blob|fileobj|\benv\.\w+\.(?:get|put|delete)\b/i;
const opOf = (name: string): Op => (/delete|remove|\bdel\b/i.test(name) ? 'delete' : /put|upload|post|save|write|create(?!SignedUrl|ReadStream)|copy/i.test(name) ? 'write' : /sign|sas/i.test(name) ? 'link' : 'read');

/** `Key` in `{ Bucket, Key: key }`, also one level down in `{ params: { Key } }` and `Params={'Key': key}`. */
function property(args: string, name: string, depth = 0): string | undefined {
  for (let i = args.indexOf('{'); i >= 0; i = args.indexOf('{', i + 1)) {
    const end = closing(args, i);
    if (end < 0) return undefined;
    for (const part of splitArgs(args.slice(i + 1, end))) {
      const m = new RegExp(String.raw`^\s*['"]?${name}['"]?\s*(?::\s*([\s\S]+))?$`).exec(part);
      if (m) return (m[1] ?? name).trim();
      if (depth < 1 && /^\s*['"]?[pP]arams['"]?\s*:\s*\{/.test(part)) return property(part, name, depth + 1);
    }
    i = end;
  }
  return undefined;
}
const named = (args: string, name: string) => splitArgs(args).map((a) => new RegExp(String.raw`^\s*${name}\s*=(?!=)\s*([\s\S]+)$`).exec(a)?.[1]?.trim()).find((x) => x !== undefined);

/** Is this a bucket? `uploads` and `homework()` are, when that is how they were made here or in another file. */
function isBucket(flow: Flow, u: Unit, receiver: string): boolean {
  if (/bucket/i.test(receiver)) return true;
  const made = (text: string | undefined) => /\.\s*(?:get_)?bucket\s*\(/.test(text ?? '');
  const [, owner, name, call] = /^((?:[\w$]+\.)*)([\w$]+)(\()?/.exec(receiver.replace(/\s/g, '')) ?? [];
  if (!name) return false;
  if (call) return made(flow.resolve(u.file, name, owner!.slice(0, -1))?.text);
  return !owner && (flow.assignsOf(u).some((a) => a.names.includes(name) && (made(a.rhs) || (a.rhs.endsWith(')') && a.rhs !== receiver && !a.rhs.includes(name) && isBucket(flow, u, a.rhs)))) || made(flow.constant(u.file, name)));
}

/** The object before `.file(` or `.blob(`: a name, or a call without much in it. */
const RECEIVER = String.raw`(?<![\w$.)])((?:[\w$]+(?:\([^()]*\))?\s*\.\s*){0,3}[\w$]+(?:\([^()]*\))?)\s*\.\s*`;

function sinksIn(flow: Flow, u: Unit): Sink[] {
  const out: Sink[] = [];
  const file = flow.text(u.file);
  const push = (c: { at: number; line: number; args: string; end: number }, key: string | undefined, op: Op) => key && out.push({ key: key.trim(), op, line: c.line, at: c.at, around: c.args });
  const signed = /getSignedUrl|presign/i;
  if (u.lang === 'js') {
    for (const c of callsTo(flow, u, /\bnew\s+(?:(?:Put|Get|Delete|Copy|Head)Object|CreateMultipartUpload|UploadPart)Command\s*\(|\bnew\s+Upload\s*\(|\bcreatePresignedPost\s*\(|(?<![\w$])(?:\w*s3\w*|r2|storage|spaces|client)\s*\.\s*(?:getObject|putObject|deleteObject|upload|getSignedUrl(?:Promise)?|headObject)\s*\(/gi)) {
      const key = property(c.args, 'Key');
      let op = opOf(c.name);
      // `s3.getSignedUrl('putObject', { … })`, `getSignedUrl(s3, new GetObjectCommand({ … }))`
      if (/getSignedUrl/.test(c.name)) op = /['"]put|upload/i.test(c.args) ? 'write' : /['"]delete/i.test(c.args) ? 'delete' : 'link';
      else if (op === 'read' && signed.test(u.text)) op = 'link';
      if (/Head/i.test(c.name)) continue;
      // The browser fills in `${filename}` itself.
      if (/PresignedPost/.test(c.name) && /^['"][^'"]*\$\{filename\}['"]$/.test(key ?? '')) out.push({ key: 'filename', op: 'write', line: c.line, at: -1, around: key! });
      else push(c, key, op);
    }
    if (/\.\s*file\s*\(/.test(u.text)) {
      for (const c of callsTo(flow, u, new RegExp(`${RECEIVER}file\\s*\\(`, 'g'))) {
        if (!isBucket(flow, u, c.name.replace(/\s*\.\s*file$/, ''))) continue;
        const next = /^\s*\.\s*(\w+)/.exec(u.text.slice(c.end))?.[1] ?? /\.\s*(getSignedUrl|delete|save|createWriteStream|download)\b/.exec(u.text.slice(c.end))?.[1] ?? 'download';
        push(c, splitArgs(c.args)[0], next === 'getSignedUrl' ? (/action\s*:\s*['"]write/.test(u.text.slice(c.end)) ? 'write' : 'link') : opOf(next));
      }
    }
    if (/blob/i.test(u.text)) {
      // Only Azure has these, so the file that made the container may be another one.
      for (const c of callsTo(flow, u, /\.\s*(?:getBlockBlobClient|getBlobClient|getAppendBlobClient|deleteBlob|uploadBlockBlob)\s*\(/g)) {
        const next = /^\s*\.\s*(\w+)/.exec(u.text.slice(c.end))?.[1] ?? /\.\s*(upload\w*|delete\w*|generateSasUrl|download\w*)\s*\(/.exec(u.text.slice(c.end))?.[1] ?? '';
        push(c, splitArgs(c.args)[0], /^\.\s*(?:delete|upload)/.test(c.name) ? opOf(c.name) : opOf(next));
      }
      for (const c of callsTo(flow, u, /\bgenerateBlobSASQueryParameters\s*\(/g)) push(c, property(c.args, 'blobName'), /parse\(\s*['"][^'"]*[cwda]/.test(c.args) ? 'write' : 'link');
    }
    // With the service key no policy of Supabase applies.
    if (/SERVICE_ROLE|supabase_?admin|admin_?client|service_?client/i.test(file)) {
      for (const c of callsTo(flow, u, /\.\s*storage\s*\.\s*from\s*\([^()]*\)\s*\.\s*(?:createSignedUrl|createSignedUploadUrl|download|upload|update|remove|move)\s*\(/g)) {
        const method = /(\w+)$/.exec(c.name)![1]!;
        push(c, splitArgs(c.args)[0]?.replace(/^\s*\[([\s\S]*)\]\s*$/, '$1'), method === 'createSignedUploadUrl' || method === 'update' ? 'write' : method === 'createSignedUrl' ? 'link' : opOf(method));
      }
    }
    if (/@vercel\/blob/.test(file)) for (const c of callsTo(flow, u, /(?<![.\w$])del\s*\(/g)) push(c, splitArgs(c.args)[0], 'delete');
    for (const c of callsTo(flow, u, /\benv\s*\.\s*\w*(?:BUCKET|R2|FILES|IMAGES|UPLOADS|STORAGE|DOCS|DOCUMENTS)\w*\s*\.\s*(?:get|put|delete)\s*\(/g)) push(c, splitArgs(c.args)[0], opOf(c.name.split('.').pop()!));
    return out;
  }
  for (const c of callsTo(flow, u, /\.\s*(?:generate_presigned_url|generate_presigned_post|get_object|put_object|delete_object|download_fileobj|upload_fileobj|download_file|upload_file)\s*\(/g)) {
    const args = splitArgs(c.args).map((a) => a.trim());
    const place = /generate_presigned_post/.test(c.name) || /download_file/.test(c.name) ? 1 : /upload_file/.test(c.name) ? 2 : -1;
    const key = named(c.args, 'Key') ?? property(c.args, 'Key') ?? (place >= 0 && args[place] && !/^\w+\s*=/.test(args[place]!) ? args[place] : undefined);
    push(c, key, /presigned_url/.test(c.name) ? (/['"]put/.test(c.args) ? 'write' : /['"]delete/.test(c.args) ? 'delete' : 'link') : opOf(c.name));
  }
  if (/\.\s*blob\s*\(/.test(u.text)) {
    for (const c of callsTo(flow, u, new RegExp(`${RECEIVER}blob\\s*\\(`, 'g'))) {
      if (!isBucket(flow, u, c.name.replace(/\s*\.\s*blob$/, ''))) continue;
      const next = /\.\s*(upload_\w+|delete|generate_signed_url|download_\w+)\s*\(/.exec(u.text.slice(c.end - 1))?.[1] ?? '';
      push(c, splitArgs(c.args)[0], opOf(next));
    }
  }
  if (/azure\.storage/.test(file)) for (const c of callsTo(flow, u, /\bget_blob_client\s*\(|\bgenerate_blob_sas\s*\(/g)) push(c, named(c.args, 'blob') ?? named(c.args, 'blob_name'), /sas/.test(c.name) ? (/(?:write|delete|create)\s*=\s*True/.test(c.args) ? 'write' : 'link') : opOf(/\.\s*(upload_blob|delete_blob|download_blob)\s*\(/.exec(u.text.slice(c.end))?.[1] ?? ''));
  return out;
}

const OWNER = /(?:^|[._])(?:\w*(?:user|session|auth|account|owner|org|organi[sz]ation|tenant|team|workspace|customer|member|claims|payload|profile|principal|identity)\w*|uid|sub|me)$|(?:user|session|auth|account|owner|org|tenant|team|workspace|member|claims|payload|profile)\w*\??\./i;
const RANDOM = /uuid|nanoid|cuid|ulid|createId|randomBytes|token_(?:hex|urlsafe)|Date\.now|getTime\(|time\.time|ObjectId/i;
/** A check whether this person may touch this file, by a function of the project's own. */
const MAY = /\b(?:assert|check|ensure|verify|can|may|authoriz\w*|has|is|require|user)_?\w*(?:own|access|permission|belongs|member|allowed|admin|authoriz)\w*\s*\(|\brole\b[^\n]{0,20}[!=]==?\s*['"](?:admin|owner)/i;
const PUBLIC_PLACE = /^[`'"]f?\/?(?:public|assets|static|images?|img|avatars?|thumbnails?|thumbs|media|products?|covers?|logos?|og|icons?)\//i;
const PUBLIC_BUCKET = /public|assets|static|\bcdn\b|images|media|avatars|thumb/i;
const short = (s: string) => s.replace(/\s+/g, ' ').slice(0, 60);

const LOOKUP = /\.\s*(?:find\w*|get|get_or_404|first|one(?:_or_none)?|select|from|query|execute|scalars?\w*|fetch\w*|single|maybeSingle|doc)\s*(?:<[^>]*>)?\s*[(`]|\bsql`/;
const FROM_REQUEST = /\b(?:req|request|formData|form|searchParams|headers|params|body|cookies|args|query_params)\s*(?:\(\s*\))?\s*\.\s*get\s*\(/;
/** `row.key`, where `row` came out of the database: the server chose that name when it saved the file. */
function stored(flow: Flow, u: Unit, expr: string, depth = 0): boolean {
  const name = /^\s*(?:String\(\s*)?([A-Za-z_$][\w$]*)/.exec(expr)?.[1];
  if (!name || depth > 3 || /[`'"]\s*\+|\+\s*[`'"]|^\s*[`'"]/.test(expr)) return false;
  return flow.assignsOf(u).some((a) => a.names.includes(name) && a.rhs !== expr && ((LOOKUP.test(a.rhs) && !FROM_REQUEST.test(a.rhs)) || stored(flow, u, a.rhs, depth + 1)));
}

/** Code outside of functions, cut down to the one statement at this place: its neighbours are other routes. */
function around(u: Unit, at: number): Unit {
  if (u.name || u.route || at < 0) return u;
  let from = 0;
  for (const m of u.text.slice(0, at).matchAll(/^[A-Za-z_$@]/gm)) from = m.index;
  const end = /\n(?=[A-Za-z_$@])/.exec(u.text.slice(at));
  const text = u.text.slice(0, from).replace(/[^\n]/g, ' ') + u.text.slice(from, end ? at + end.index : undefined);
  return { ...u, text, assigns: [] };
}

/** The start of the key belongs to the person who is signed in, or the file was looked up before. */
function decidedHere(flow: Flow, u: Unit, s: Sink): boolean {
  if (stored(flow, u, s.key)) return true;
  const from = expanded(flow, u, s.key);
  const names = [...from.matchAll(/(?<![.\w$'"])[A-Za-z_$][\w$]*(?:\??\.[\w$]+)*/g)].map((m) => m[0]);
  if (names.some((n) => OWNER.test(n) && !flow.exposure(u, n))) return true;
  if (s.op === 'write' && RANDOM.test(from)) return true;
  // Taken from a list, or a name that nobody guesses. A pattern only says what a name looks like, not whose file it is.
  if (names.some((n) => flow.exposure(u, n) && ['fixed', 'random'].includes(flow.limit(u, n) ?? ''))) return true;
  const before = u.text.slice(0, s.at);
  if (MAY.test(before) || u.route?.guards.some((g) => /admin|staff/i.test(g)) || isAdminPath(u.route?.path ?? '')) return true;
  // `key.startsWith(`${user.id}/`)`, but not `key.startsWith('uploads/')`, which everybody's files do.
  if (/\.\s*starts[wW]ith\s*\(\s*(?:f["']|`[^`]*\$\{|[A-Za-z_$][\w$.]*\s*(?:[(),+]))/.test(before)) return true;
  // Looked up in the database by the same value.
  const theirs = names.filter((n) => flow.exposure(u, n)).map((n) => n.split('.').pop()!.replace(/\$/g, '\\$'));
  // In `files.get('/thumb', async (req, res) => { …` the call is still open: that is the route itself, not a question to the database.
  const reads = [...before.matchAll(/\.\s*(?:find\w*|select|eq|where|filter\w*|query|execute|get_or_404|get|first|scalar\w*)\s*\(/g)].map((m) => [m.index + m[0].length, closing(before, m.index + m[0].length - 1)] as const).filter(([, end]) => end < before.length).map(([from, end]) => withoutStrings(before.slice(from, end), u.lang));
  return theirs.some((n) => reads.some((r) => new RegExp(String.raw`(?<![\w$])${n}(?![\w$])`).test(r) && /owner|user|org|tenant|account|team|member|workspace|customer/i.test(r + before)));
}

export function storageKeys(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  const direct = new Map<Unit, Sink[]>();
  /** `signedUrl(key)` in a helper: then the question is who calls it, and with what. */
  const helpers = new Map<Unit, Array<{ index: number; prop?: string; op: Op; around: string }>>();
  let all: Flow | undefined;
  eachUnit(graph, HINT, true, (flow, u) => {
    if (isTestFile(u.file)) return;
    all = flow;
    const sinks = sinksIn(flow, u);
    if (!sinks.length) return;
    direct.set(u, sinks);
    if (u.route || u.action || !u.name || flow.reads(u)) return;
    for (const s of sinks) {
      const from = expanded(flow, u, s.key);
      u.params.forEach((p, index) => {
        for (const n of p.names) if (new RegExp(String.raw`(?<![.\w$])${n.name.replace(/\$/g, '\\$')}(?![\w$])`).test(from) && !OWNER.test(n.name) && !decidedHere(flow, u, s)) helpers.set(u, [...(helpers.get(u) ?? []), { index, prop: n.key, op: s.op, around: s.around }]);
      });
    }
  });
  if (!all) return out;
  const report = (flow: Flow, whole: Unit, s: Sink) => {
    const u = around(whole, s.at);
    const visitors = s.at < 0 || (!!flow.exposure(u, s.key) && !decidedHere(flow, u, s));
    if (!visitors) return;
    const reading = s.op === 'read' || s.op === 'link';
    if (reading && (PUBLIC_PLACE.test(s.key) || PUBLIC_BUCKET.test(property(s.around, 'Bucket') ?? named(s.around, 'Bucket') ?? /from\(\s*['"]([^'"]+)/.exec(u.text.slice(s.at, s.at + 80))?.[1] ?? ''))) return;
    if (out.some((o) => o.file === u.file && o.line === s.line)) return;
    const what = { write: 'replaces it', delete: 'deletes it', read: 'gets its contents', link: 'gets a link to it' }[s.op];
    out.push(
      finding(
        rule,
        u.file,
        s.line,
        `The visitor decides which stored file this is (${short(s.key)}). Whoever sends the name of someone else's file ${what}.`,
        s.op === 'write' ? "Make the name on the server, for example `${user.id}/${randomUUID()}`, and keep the visitor's file name only as a label." : 'Take an id from the request, look the file up together with its owner (`where: { id, ownerId: user.id }`), and use the key that is stored there.',
        s.op === 'read' ? 'medium' : 'high',
      ),
    );
  };
  for (const [u, sinks] of direct) if (!helpers.has(u)) for (const s of sinks) report(all, u, s);
  if (!helpers.size) return out;
  const byName = new Map([...helpers.keys()].map((h) => [h.name!, h]));
  const call = new RegExp(String.raw`(?<![\w$])((?:[\w$]+\s*\.\s*)*)(${[...byName.keys()].map((n) => n.replace(/\$/g, '\\$')).join('|')})\s*\(`, 'g');
  eachUnit(graph, call.source ? new RegExp(call.source) : HINT, true, (flow, u) => {
    if (isTestFile(u.file) || helpers.has(u)) return;
    for (const c of callsTo(flow, u, call)) {
      const parts = c.name.split('.').map((x) => x.trim());
      const helper = flow.resolve(u.file, parts.pop()!, parts.join('.'));
      for (const h of (helper && helpers.get(helper)) ?? []) {
        const arg = splitArgs(c.args)[h.index];
        const key = arg && h.prop ? property(arg, h.prop) : arg;
        if (key) report(flow, u, { key: key.trim(), op: h.op, line: c.line, at: c.at, around: h.around });
      }
    }
  });
  return out;
}

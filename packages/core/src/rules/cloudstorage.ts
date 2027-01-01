// Private files that are opened to everyone in Azure, Google Cloud and AWS. Part of public-bucket.
import { insideParens, lineAt, maskComments, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { flag, instances, isPractice, known, oncePerPlace, type Resource, resources, runs, spot, statements, texts } from '../infra.js';
import { get, isTrue, items, str } from '../parse/config.js';
import type { Finding, Severity } from '../types.js';
import { isBundle, isTestFile } from '../util.js';
import { PRIVATE_FILES, PRIVATE_FIX, SHOWN, words } from './platform.js';
import { finding, type Rule } from './rule.js';

const EVERYONE = /\ball(?:Authenticated)?Users\b/i;
/** Google roles that let their holder add, replace or delete files. */
const WRITES = /object(?:Admin|Creator|User)|storage\.admin|legacy(?:Bucket|Object)(?:Writer|Owner)|\b(?:WRITER|OWNER)\b|:(?:W|WRITE|O|admin|objectAdmin|legacyBucketWriter)\b|publicReadWrite/i;

/** Do these names say that the files are about a person or a business, and not made to be shown? */
const personal = (...names: string[]): boolean => {
  const about = words(names.join(' ').replace(/\$?\{[^{}]*\}/g, ' ')).replace(/\b(?:documentation|licenses?|press|podcast|open)\b\s*\w*/gi, ' ');
  return PRIVATE_FILES.test(about) && !SHOWN.test(about);
};

/** What a call is given when it saves a file for everyone: Google's words, and Amazon's. */
const GOOGLE_OPEN = /\bpublic\s*:\s*true\b|\bpredefined_?acl["']?\s*[:=]\s*["']publicRead(?:Write)?["']/i;
const AMAZON_OPEN = /\bacl["']?\s*:\s*["']public-read(?:-write)?["']/i;

const EXPIRING = 'and hand out links that expire after a few minutes, once you have checked who is asking';

export function cloudFiles(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  const read = (file: string, line: number, name: string, how: string, severity: Severity = 'high', note = '') => void (isPractice(file) || out.push(finding(rule, file, line, `Anyone on the internet can open the files in ${name ? `"${name}"` : 'this storage'} without signing in${note}.`, `${how}, ${EXPIRING}.`, severity)));
  const write = (file: string, line: number, name: string) => out.push(finding(rule, file, line, `Anyone on the internet can add, replace or delete files in ${name ? `"${name}"` : 'this storage'}, at your cost and under your name.`, 'Remove this right for everyone. Let your server write the files, or give a signed-in person a link for one upload that expires (`getSignedUrl`).', 'critical'));
  const all = resources(graph).filter((r) => !r.data && !isPractice(r.file)).flatMap((r) => instances(graph, r));
  const azure = azureAccount(graph);

  for (const r of all) {
    const value = (key: string) => known(graph, r, get(r.body, key));
    const line = (key: string) => get(r.body, key)?.line ?? r.line;
    const named = (key: string) => value(key)?.text ?? '';

    if (azure && /storagecontainer$|blobservicescontainers$|storageblobcontainer$|blobcontainer$/.test(r.id)) {
      const key = get(r.body, 'container_access_type') ? 'container_access_type' : 'publicAccess';
      const name = (named('name') || named('containerName') || r.name).split('/').at(-1)!;
      const access = value(key);
      if (access && /^(?:blob|container)$/i.test(access.text ?? '') && personal(name, r.name)) {
        const at = spot(r, access);
        read(at.file, at.line, name, 'Set the access of the container to private', azure, at.note);
      }
    }

    if (/^(?:google|gcp)storage(?:bucketiam(?:member|binding)|bucketaccesscontrol|defaultobjectaccesscontrol|objectaccesscontrol|bucketacl|defaultobjectacl)$/.test(r.id)) {
      const who = ['member', 'members', 'entity', 'role_entity', 'predefined_acl'].find((k) => texts(graph, r, get(r.body, k)).some((t) => EVERYONE.test(t) || /^publicRead/.test(t)));
      if (!who) continue;
      const bucket = str(r.body, 'bucket');
      const made = all.find((x) => x.kind === 'google_storage_bucket' && bucket.includes(`google_storage_bucket.${x.name}.`));
      // A website is meant to be read, and Google ignores the rule when the bucket refuses public access.
      if (made && (get(made.body, 'website') || /^enforced$/.test(known(graph, made, get(made.body, 'public_access_prevention'))?.text ?? ''))) continue;
      const name = (made && known(graph, made, get(made.body, 'name'))?.text) || named('bucket') || made?.name || '';
      if (WRITES.test(`${named('role')} ${texts(graph, r, get(r.body, who)).join(' ')}`)) write(r.file, line(who), name);
      else if (personal(name, made?.name ?? bucket, r.name)) read(r.file, line(who), name, 'Remove `allUsers` from the bucket');
    }

    // CDK
    if (/^(?:aws)?s3bucket$|^bucket$/.test(r.id) && isTrue(value('publicReadAccess')) && personal(r.name, named('bucketName'))) read(r.file, line('publicReadAccess'), named('bucketName') || r.name, 'Remove `publicReadAccess`');

    // Copies of a whole database
    if (/^aws(?:rds)?(?:db|rds)(?:cluster)?snapshot(?:copy)?$/.test(r.id) && texts(graph, r, get(r.body, 'shared_accounts')).includes('all')) snapshot(r.file, line('shared_accounts'));
    if (/^(?:google|gcp)bigquerydataset/.test(r.id)) {
      const name = named('dataset_id') || r.name;
      if (/public|open|sample|demo/i.test(`${name} ${r.name}`)) continue;
      const own = ['member', 'members'].find((k) => texts(graph, r, get(r.body, k)).some((t) => EVERYONE.test(t)));
      const block = [...items(r.body, 'access'), ...items(r.body, 'accesses'), ...(own ? [] : [r.body])].find((a) => EVERYONE.test(str(a, 'special_group')) || EVERYONE.test(str(a, 'iam_member')));
      if (own || block) out.push(finding(rule, r.file, own ? line(own) : (get(block, 'special_group') ?? get(block, 'iam_member'))!.line, `Anyone with a Google account can read the tables in "${name}". The name of this group sounds like your own people, but it means every Google user in the world.`, 'Name the accounts, groups or the domain that may read it.'));
    }
  }

  function snapshot(file: string, line: number) {
    out.push(finding(rule, file, line, 'This gives a full copy of the database to every AWS customer. Public copies are listed, and people search them for passwords and personal data.', 'Remove `all`, and share the copy with the 12-digit number of the one account that needs it.', 'critical'));
  }

  for (const c of runs(graph)) {
    if (isPractice(c.file)) continue;
    const t = c.text;
    if (/\baz\s+storage\s+container\s+(?:create|set-permission)\b/.test(t)) {
      if (!azure || /UseDevelopmentStorage/.test(t)) continue;
      const name = flag(t, '--name') ?? flag(t, '-n') ?? '';
      if (/^(?:blob|container)$/i.test(flag(t, '--public-access') ?? '') && personal(name)) read(c.file, c.line, name, 'Leave `--public-access` out', azure);
    } else if (/\bgsutil\b.*\b(?:iam|acl|defacl)\s+ch\b|\bgcloud\s+storage\s+buckets\s+add-iam-policy-binding\b/.test(t) && EVERYONE.test(t) && !/\s-d\s/.test(t)) {
      const name = /gs:\/\/([^\s"']+)/.exec(t)?.[1] ?? '';
      if (WRITES.test(t)) write(c.file, c.line, name);
      else if (personal(name)) read(c.file, c.line, name, 'Do not run this command, remove `allUsers` from the bucket');
    } else if (/\baws\s+s3(?:api)?\b/.test(t) && /^public-read/.test(flag(t, '--acl') ?? '')) {
      if (flag(t, '--acl') === 'public-read-write') write(c.file, c.line, flag(t, '--bucket') ?? '');
      else if (personal(flag(t, '--bucket') ?? '', flag(t, '--key') ?? '', /s3:\/\/([^\s"']+)/.exec(t)?.[1] ?? '')) read(c.file, c.line, flag(t, '--bucket') ?? '', 'Leave `--acl public-read` out');
    } else if (/\baws\s+rds\s+modify-db-(?:cluster-)?snapshot-attribute\b/.test(t) && /^\[?["']?all\b/.test(flag(t, '--values-to-add') ?? '')) snapshot(c.file, c.line);
    else if (/\baws\s+ec2\s+modify-snapshot-attribute\b/.test(t) && (/\badd=\[?\{?group=all/i.test(t) || (flag(t, '--group-names') === 'all' && flag(t, '--operation-type') === 'add'))) snapshot(c.file, c.line);
  }

  for (const [file, rec] of graph.files) {
    if (!['ts', 'tsx', 'js', 'py'].includes(rec.lang) || isTestFile(file) || isPractice(file) || isBundle(rec)) continue;
    const raw = graph.read(file);
    if (!/ContainerClient|createContainer|create_container|makePublic|make_public|grantPublicAccess|grant_public_access|napshot_?[Aa]ttribute|predefined_?[Aa]cl|\bpublic\s*:\s*true|lib-storage|multer-?[sS]3|\bacl\s*\.\s*\w/.test(raw)) continue;
    const text = maskComments(raw, rec.lang);
    for (const m of text.matchAll(/\b(create|createIfNotExists|createContainer|create_container|setAccessPolicy|set_container_access_policy|makePublic|make_public|grantPublicAccess|grant_public_access|save|copy|createWriteStream|upload|upload_from_\w{4,8}|Upload|multerS3|modifyDBSnapshotAttribute|modify_db_snapshot_attribute|ModifyDBSnapshotAttributeCommand)\s*\(/g)) {
      const args = insideParens(text, m.index + m[0].length - 1);
      const line = lineAt(text, m.index);
      if (/napshot/.test(m[1]!)) {
        if (/\bValuesToAdd["']?\s*[:=]\s*\[\s*["']all["']/.test(args)) snapshot(file, line);
        continue;
      }
      const open = opening(m[1]!, args, raw);
      if (open !== undefined) {
        if (open >= 0 && personal(trail(text, m.index, args))) read(file, lineAt(text, m.index + m[0].length + open), '', 'Leave out the option that opens the file to everyone');
        continue;
      }
      const google = /^make_?public$|^grant_?public/i.test(m[1]!);
      if (!google && (!azure || !/\b(?:access|public_access)\s*[:=]\s*(?:["'](?:blob|container)["']|\w*\.?PublicAccess\.(?:blob|container)\b)|^\s*["'](?:blob|container)["']/i.test(args))) continue;
      const said = trail(text, m.index, args);
      if (personal(said)) read(file, line, '', google ? 'Remove this call' : 'Create the container without public access', google ? 'high' : azure);
    }
    // Google's list of who may open one file: `file.acl.add({ entity: 'allUsers', … })`, `blob.acl.all().grant_read()`
    for (const m of text.matchAll(/\bacl(?:\.(?:default|readers|owners))*\.(add|addAllUsers|save_?predefined|all\(\)\.grant_(?:read|write|owner))\s*\(/gi)) {
      const args = insideParens(text, m.index + m[0].length - 1);
      const forAll = /^add$/i.test(m[1]!) ? EVERYONE.test(args) : /^save/i.test(m[1]!) ? /publicRead/.test(args) : true;
      if (!forAll) continue;
      if (WRITES.test(args) || /owners|grant_(?:write|owner)/i.test(m[0])) write(file, lineAt(text, m.index), '');
      else if (personal(trail(text, m.index, args))) read(file, lineAt(text, m.index), '', 'Remove this call');
    }
  }
  return oncePerPlace(out);
}

/** Where the options of a call that saves a file open it to everyone, -1 when they do not. Undefined for calls that save nothing. */
function opening(name: string, args: string, file: string): number | undefined {
  if (!/^(?:save|copy|createWriteStream|upload\w*|Upload|multerS3)$/.test(name)) return undefined;
  if (/^[Um]/.test(name)) return args.search(AMAZON_OPEN);
  // The options come last. What comes first in `invoice.save({ public: true })` is a record.
  const from = /^(?:save|copy|upload)$/.test(name) ? (splitArgs(args)[0]?.length ?? 0) : 0;
  const at = /bucket|storage/i.test(file) ? args.slice(from).search(GOOGLE_OPEN) : -1;
  return at < 0 ? -1 : from + at;
}

/** Bucket policies in blocks and in code: `principals { identifiers = ["*"] }`, `new iam.AnyPrincipal()`. `done` is what was found in them as text. */
export function openPolicies(rule: Rule, graph: ProjectGraph, done: Finding[]): Finding[] {
  const out: Finding[] = [];
  const all = resources(graph);
  for (const s of statements(graph)) {
    if (!s.allow || s.conditions.length || !s.principals.includes('*') || !s.actions.some((a) => /^(?:s3:)?(?:\*|get\*|getobject\*?)$/.test(a)) || isPractice(s.file)) continue;
    if (done.some((f) => f.file === s.file && (!/\.tf$/.test(s.file) || Math.abs(f.line - s.principalLine) < 2))) continue;
    const about = s.resources.join(' ');
    const bucket = /\baws_s3_bucket\.([\w-]+)/.exec(about)?.[1];
    const of = (kind: string): Resource[] => all.filter((r) => bucket && r.kind === kind && (r.name === bucket || str(r.body, 'bucket').includes(`aws_s3_bucket.${bucket}.`)));
    const made = of('aws_s3_bucket').find((r) => r.name === bucket);
    // A website is meant to be read, and Amazon refuses the policy when the bucket blocks public access.
    if (get(made?.body, 'website') || of('aws_s3_bucket_website_configuration').length) continue;
    if (of('aws_s3_bucket_public_access_block').some((r) => ['block_public_policy', 'restrict_public_buckets'].some((k) => isTrue(known(graph, r, get(r.body, k)))))) continue;
    if (personal(about, (made && known(graph, made, get(made.body, 'bucket'))?.text) ?? '')) out.push(finding(rule, s.file, s.principalLine, 'Private files are made public here, so anyone who gets or guesses an address can open them without signing in.', PRIVATE_FIX));
  }
  return out;
}

/** Azure refuses public containers unless the account allows them. Version 4 and older of the Terraform provider allow them when nothing is said. */
function azureAccount(graph: ProjectGraph): Severity | undefined {
  const said = resources(graph)
    .filter((r) => /storageaccounts?$/.test(r.id))
    .map((r) => known(graph, r, get(r.body, 'allow_nested_items_to_be_public') ?? get(r.body, 'allowBlobPublicAccess')))
    .filter((n) => n !== undefined);
  for (const c of runs(graph)) {
    const given = /\baz\s+storage\s+account\b/.test(c.text) ? flag(c.text, '--allow-blob-public-access') : undefined;
    if (given) said.push({ line: c.line, text: given });
  }
  if (said.length) return said.some((n) => isTrue(n)) ? 'high' : undefined;
  const old = [...graph.files.keys()].some((f) => /\.tf$/.test(f) && /\bazurerm\s*=\s*\{[^{}]*\bversion\s*=\s*"[~>=<\s]*[1-4]\b(?![^"]*\b[5-9]\.)/.test(graph.read(f)));
  return old ? 'medium' : undefined;
}

/** What the code around a call says about the thing it works on: its chain, and the variables in it up to three steps back. */
function trail(text: string, at: number, args: string): string {
  const before = text.slice(Math.max(0, at - 2500), at);
  const from = Math.max(before.lastIndexOf(';'), before.lastIndexOf('\n\n'), before.search(/\n[^\n.]*(?:\n\s*\.[^\n]*)*$/));
  let said = `${before.slice(from + 1)} ${args}`;
  let names = said;
  for (let step = 0; step < 3; step++) {
    const found: string[] = [];
    for (const [, name] of names.matchAll(/(?<![\w$.'"`])([A-Za-z_$][\w$]*)/g)) {
      const value = new RegExp(`(?:^|[\\s,({])${name!.replace(/\$/g, '\\$')}\\s*(?::[^=\\n]{1,60})?=(?![=>])\\s*([^\\n;]+)`).exec(text)?.[1];
      if (value && !said.includes(value)) found.push(value);
    }
    if (!found.length) break;
    said += ` ${(names = found.join(' '))}`;
  }
  const holder = [...before.matchAll(/\bdef\s+(\w+)|\bfunction\s+([\w$]+)|\b(?:const|let)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:\([^()]*\)|\w+)\s*(?::[^=]+)?=>/g)].at(-1);
  return `${said.replace(GOOGLE_OPEN, ' ').replace(AMAZON_OPEN, ' ').replace(/\b(?:content_?type|mime)\w*["']?\s*[:=][^,)}]*|public_?access|make_?public|\bids?\b|\bexport\s+(?=async|function|const|default|class)/gi, ' ')} ${holder?.slice(1).find(Boolean) ?? ''}`;
}

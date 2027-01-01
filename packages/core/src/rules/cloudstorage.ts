// Private files that are opened to everyone in Azure, Google Cloud and AWS. Part of public-bucket.
import { insideParens, lineAt, maskComments } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { runs, flag, isPractice, known, resources, texts } from '../infra.js';
import { get, isTrue, items, str } from '../parse/config.js';
import type { Finding, Severity } from '../types.js';
import { isBundle, isTestFile } from '../util.js';
import { PRIVATE_FILES, SHOWN, words } from './platform.js';
import { finding, type Rule } from './rule.js';

const EVERYONE = /\ball(?:Authenticated)?Users\b/i;
/** Google roles that let their holder add, replace or delete files. */
const WRITES = /object(?:Admin|Creator|User)|storage\.admin|legacy(?:Bucket|Object)(?:Writer|Owner)|\b(?:WRITER|OWNER)\b|:(?:W|WRITE|O|admin|objectAdmin|legacyBucketWriter)\b|publicReadWrite/i;

/** Do these names say that the files are about a person or a business, and not made to be shown? */
const personal = (...names: string[]): boolean => {
  const about = words(names.join(' ').replace(/\$?\{[^{}]*\}/g, ' ')).replace(/\b(?:documentation|licenses?|press|podcast|open)\b\s*\w*/gi, ' ');
  return PRIVATE_FILES.test(about) && !SHOWN.test(about);
};

const EXPIRING = 'and hand out links that expire after a few minutes, once you have checked who is asking';

export function cloudFiles(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  const read = (file: string, line: number, name: string, how: string, severity: Severity = 'high') => out.push(finding(rule, file, line, `Anyone on the internet can open the files in ${name ? `"${name}"` : 'this storage'} without signing in.`, `${how}, ${EXPIRING}.`, severity));
  const write = (file: string, line: number, name: string) => out.push(finding(rule, file, line, `Anyone on the internet can add, replace or delete files in ${name ? `"${name}"` : 'this storage'}, at your cost and under your name.`, 'Remove this right for everyone. Let your server write the files, or give a signed-in person a link for one upload that expires (`getSignedUrl`).', 'critical'));
  const all = resources(graph).filter((r) => !r.data && !isPractice(r.file));
  const azure = azureAccount(graph);

  for (const r of all) {
    const value = (key: string) => known(graph, r, get(r.body, key));
    const line = (key: string) => get(r.body, key)?.line ?? r.line;
    const named = (key: string) => value(key)?.text ?? '';

    if (azure && /storagecontainer$|blobservicescontainers$|storageblobcontainer$|blobcontainer$/.test(r.id)) {
      const key = get(r.body, 'container_access_type') ? 'container_access_type' : 'publicAccess';
      const name = (named('name') || named('containerName') || r.name).split('/').at(-1)!;
      if (/^(?:blob|container)$/i.test(named(key)) && personal(name, r.name)) read(r.file, line(key), name, 'Set the access of the container to private', azure);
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
    if (!/ContainerClient|createContainer|create_container|makePublic|make_public|napshot_?[Aa]ttribute/.test(raw)) continue;
    const text = maskComments(raw, rec.lang);
    for (const m of text.matchAll(/\b(create|createIfNotExists|createContainer|create_container|setAccessPolicy|set_container_access_policy|makePublic|make_public|modifyDBSnapshotAttribute|modify_db_snapshot_attribute|ModifyDBSnapshotAttributeCommand)\s*\(/g)) {
      const args = insideParens(text, m.index + m[0].length - 1);
      const line = lineAt(text, m.index);
      if (/napshot/.test(m[1]!)) {
        if (/\bValuesToAdd["']?\s*[:=]\s*\[\s*["']all["']/.test(args)) snapshot(file, line);
        continue;
      }
      const google = /^make_?public$/i.test(m[1]!);
      if (!google && (!azure || !/\b(?:access|public_access)\s*[:=]\s*(?:["'](?:blob|container)["']|\w*\.?PublicAccess\.(?:blob|container)\b)|^\s*["'](?:blob|container)["']/i.test(args))) continue;
      const said = trail(text, m.index, args);
      if (personal(said)) read(file, line, '', google ? 'Remove this call' : 'Create the container without public access', google ? 'high' : azure);
    }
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
  return `${said.replace(/\b(?:content_?type|mime)\w*["']?\s*[:=][^,)}]*|public_?access|make_?public|\bids?\b|\bexport\s+(?=async|function|const|default|class)/gi, ' ')} ${holder?.slice(1).find(Boolean) ?? ''}`;
}

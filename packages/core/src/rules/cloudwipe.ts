// Safety switches of clouds and tools that somebody turned off, so one command or one empty value deletes everything. Part of data-wipe.
import { maskComments } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { runs, isPractice, known, origin, resources, workflows } from '../infra.js';
import { get, isTrue, readObject, str } from '../parse/config.js';
import type { Finding } from '../types.js';
import { isTestFile } from '../util.js';
import { callsTo, eachUnit } from './injection.js';
import { finding, type Rule } from './rule.js';
import { validatedRoute } from './taint.js';

/** Commands that delete running services with their data and do not ask first. */
export const CLOUD_WIPES =
  /\bterraform\s+(?:-chdir=\S+\s+)?(?:destroy|apply\s[^&|;\n]*-destroy)\b[^&|;\n]*-auto-approve\b|\bpulumi\s+destroy\b[^&|;\n]*(?:\s-\w*y\b|--yes\b)|\bcdk\s+destroy\b[^&|;\n]*(?:\s-f\b|--force\b)|\baws\s+(?:s3\s+rb\b[^&|;\n]*--force\b|rds\s+delete-db-(?:instance|cluster)\b|dynamodb\s+delete-table\b|cloudformation\s+delete-stack\b)|\baz\s+group\s+delete\b[^&|;\n]*(?:\s-y\b|--yes\b)|\bgcloud\s+(?:sql\s+instances|projects|firestore\s+databases)\s+delete\b[^&|;\n]*(?:\s-q\b|--quiet\b)|\bkubectl\s+delete\s+(?:ns|namespaces?|pvc|pv|persistentvolumeclaims?)\b|\b(?:serverless|sls)\s+remove\b/;
const SHORT_LIVED = /preview|staging|ephemeral|review|sandbox|\bpr[-_$]|test|\bdev|demo|feature|nightly|e2e/i;

/** Stores that hold what people gave to the app, by their name. */
const KEPT = /upload|user|customer|client|order|document|invoice|receipt|backup|media|photo|image|video|file|record|patient|data|content|attachment|avatar|message|export|report|prod|member|payment/i;
const PASSING = /\blogs?\b|logging|\btmp\b|temp|cache|build|artifact|static|\bassets?\b|\bsite\b|website|\bcdn\b|deploy|source|lambda|\bci\b|trail|athena|session|connection|lock|token|idempoten|queue|thumb|derived/i;
const spaced = (s: string) => s.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[-_/.]/g, ' ');

const ONE_COMMAND = 'Deleting the stack, or a change that makes the tool replace it,';

export function switchedOff(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  for (const r of resources(graph)) {
    if (r.data || isPractice(r.file)) continue;
    const value = (key: string) => known(graph, r, get(r.body, key));
    const name = value('bucket')?.text || value('name')?.text || value('bucketName')?.text || value('dataset_id')?.text || r.name;
    const about = spaced(`${r.name} ${name}`);
    if (SHORT_LIVED.test(about) || PASSING.test(about)) continue;
    const say = (key: string, message: string, fix: string, severity: Finding['severity'] = 'medium') => out.push(finding(rule, r.file, get(r.body, key)?.line ?? get(r.outer, key)?.line ?? r.line, message, fix, severity));

    if (/^(?:aws)?s3bucket(?:v2)?$|^(?:google|gcp)storagebucket$/.test(r.id) && KEPT.test(about)) {
      const force = value('force_destroy');
      if (isTrue(force)) say('force_destroy', `One \`terraform destroy\`, or a changed name, deletes "${name}" with every file in it${origin(r, force)}. Without this switch the tool refuses to delete a bucket that still holds files.`, 'Remove `force_destroy`, and turn on versioning so that deleted files can be brought back.');
      if (isTrue(value('autoDeleteObjects')) && /^(?:\w+\.)*RemovalPolicy\.DESTROY$/.test(str(r.body, 'removalPolicy'))) say('autoDeleteObjects', `${ONE_COMMAND} deletes "${name}" with every file in it.`, 'Remove `autoDeleteObjects` and use `RemovalPolicy.RETAIN`.');
    }
    if (/^(?:google|gcp)bigquerydataset$/.test(r.id) && isTrue(value('delete_contents_on_destroy'))) say('delete_contents_on_destroy', `One \`terraform destroy\`, or a changed name, deletes "${name}" with every table in it. Without this switch the tool refuses to delete a dataset that still holds tables.`, 'Remove `delete_contents_on_destroy`.');

    const database = /db(?:cluster)?instance$|dbcluster$|rdscluster$|docdbcluster$|neptunecluster$|database(?:instance|cluster)$/.test(r.id);
    const copy = get(r.body, 'replicate_source_db') ?? get(r.body, 'SourceDBInstanceIdentifier');
    const days = value('backup_retention_period')?.text ?? /\bDuration\.days\(\s*(\d+)\s*\)/i.exec(str(r.body, 'backupRetention'))?.[1];
    if (database && days === '0' && !copy && !/replica/i.test(about)) say(get(r.body, 'backup_retention_period') ? 'backup_retention_period' : 'backupRetention', `Automatic backups of the database are switched off${origin(r, value('backup_retention_period'))}. After a wrong delete or a broken update there is nothing to go back to.`, 'Keep at least 7 days of backups, and try once to restore one.', 'high');

    // What holds people's data, and is deleted together with the stack
    if (/(?:^|dynamodb|ddb)(?:global)?table(?:v2)?$|userpool$|efsfilesystem$|^filesystem$/.test(r.id) || database) {
      // Databases keep a last copy unless this line says otherwise. Tables never do, so there the line only says what happens anyway.
      if (database && r.from === 'cloudformation' && str(r.outer, 'DeletionPolicy') === 'Delete' && !get(r.body, 'DBClusterIdentifier')) say('DeletionPolicy', `${ONE_COMMAND} deletes ${r.name} without a last backup.`, 'Write `DeletionPolicy: Snapshot` and `UpdateReplacePolicy: Snapshot`.');
      if (r.from === 'code' && !get(r.body, 'timeToLiveAttribute') && /^(?:\w+\.)*RemovalPolicy\.DESTROY$/.test(str(r.body, 'removalPolicy'))) say('removalPolicy', `${ONE_COMMAND} deletes ${name ? `"${name}"` : 'this store'} with everything in it.`, 'Use `RemovalPolicy.RETAIN` (or `SNAPSHOT` for a database) for everything that holds real data, and DESTROY only in stacks for tests.');
    }
  }

  for (const file of graph.files.keys()) {
    if (!/\.tf$/.test(file) || isPractice(file)) continue;
    const at = graph.read(file).split('\n').findIndex((l) => /^\s*prevent_deletion_if_contains_resources\s*=\s*false\b/.test(l));
    if (at >= 0) out.push(finding(rule, file, at + 1, 'Deleting a resource group now also deletes everything inside it that Terraform does not know about, such as a database somebody added by hand.', 'Remove this line. Azure’s provider then stops and lists what is still in the group.', 'medium'));
  }

  // Pipelines that run without anybody watching
  for (const w of workflows(graph)) {
    if (!w.on.some((e) => /^(?:push|schedule|release)$/.test(e)) || SHORT_LIVED.test(w.file)) continue;
    for (const c of runs(graph)) {
      const found = c.file === w.file && !SHORT_LIVED.test(c.text) && CLOUD_WIPES.exec(c.text);
      if (found) out.push(finding(rule, c.file, c.line, `This pipeline runs by itself and executes \`${found[0].trim()}\`, which deletes running services together with their data, without asking.`, 'Move it to a pipeline of its own that only starts by hand (`workflow_dispatch`) and needs an approval.', 'critical'));
    }
  }
  out.push(...shadowDatabase(rule, graph), ...vanishingFilter(rule, graph));
  return out;
}

/** Prisma empties its shadow database every time it works out a migration. Here that is the real one. */
function shadowDatabase(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  const add = (file: string, line: number) => out.push(finding(rule, file, line, 'Prisma empties its shadow database each time it works out a migration, and here the shadow database is the real one. The next `prisma migrate dev` or `prisma migrate diff` deletes all data.', 'Give it an empty database of its own in `SHADOW_DATABASE_URL`, or remove the setting: on your own computer Prisma makes one by itself.', 'critical'));
  const same = (s: string) => s.replace(/['"\s]/g, '').replace(/^process\.env\.(\w+)!?$|^env\((\w+)\)$/, 'env:$1$2');
  for (const file of graph.files.keys()) {
    const schema = /\.prisma$/.test(file);
    if ((!schema && !/(^|\/)prisma\.config\.[cm]?[jt]s$/.test(file)) || isPractice(file)) continue;
    const lines = maskComments(graph.read(file), 'ts').split('\n');
    const all = lines.flatMap((l, i) => [...l.matchAll(/\b(url|directUrl|shadowDatabaseUrl)\s*[=:]\s*(env\([^)]*\)|process\.env\.\w+!?|["'][^"']+["'])/g)].map((m) => ({ key: m[1]!, value: same(m[2]!), line: i + 1 })));
    const shadow = all.find((x) => x.key === 'shadowDatabaseUrl');
    if (shadow && all.some((x) => x !== shadow && x.value === shadow.value)) add(file, shadow.line);
  }
  for (const c of runs(graph)) {
    if (!/\bprisma\b/.test(c.text) || !/--shadow-database-url[=\s]+["']?\$\{?(?:\{\s*(?:secrets|env|vars)\.)?(?:DATABASE|DIRECT|POSTGRES|DB|PROD\w*)_URL\b/.test(c.text) || isPractice(c.file)) continue;
    // A pipeline that starts a database of its own
    if (/\b(?:localhost|127\.0\.0\.1)\b|^\s+services:/m.test(graph.read(c.file))) continue;
    add(c.file, c.line);
  }
  return out;
}

/** `deleteMany({ where: { userId: body.userId } })`: Prisma drops a filter whose value is undefined, so a request without it hits every row. */
function vanishingFilter(rule: Rule, graph: ProjectGraph): Finding[] {
  const schemas = [...graph.files.keys()].filter((f) => /\.prisma$/.test(f));
  if (!schemas.length || schemas.some((f) => /strictUndefinedChecks/.test(graph.read(f)))) return [];
  const out: Finding[] = [];
  eachUnit(graph, /\b(?:deleteMany|updateMany)\s*\(/, true, (flow, u) => {
    if (u.lang !== 'js' || isTestFile(u.file) || validatedRoute(u)) return;
    for (const c of callsTo(flow, u, /\.\s*(deleteMany|updateMany)\s*\(/g)) {
      const before = u.text.slice(0, c.at);
      const where = get(readObject(c.args.trim(), 0, 1), 'where');
      const values = [...(where?.map?.values() ?? [])].map((n) => (n.quoted ? '' : (n.text ?? '')));
      if (!values.length || /\b(?:safe)?parse(?:Async)?\s*\(|validate|\bassert|invariant/i.test(before.replace(/JSON\.parse/g, ''))) continue;
      const missing = (value: string): boolean => {
        const field = /^(?:(?:req|request|ctx\.req|c\.req)\.(?:body|query)|(\w+))(?:\.(\w+))?$/.exec(value);
        if (!field) return false;
        const name = field[2] ?? field[1]!;
        const source = String.raw`(?:await\s+)?(?:req|request|ctx\.req|c\.req)\.(?:body|query|json\(\))`;
        const body = new RegExp(String.raw`\b(\w+)\s*(?::[^=\n]+)?=\s*\(?${source}`).exec(before)?.[1];
        const given = field[1] ? (field[2] ? field[1] === body : new RegExp(String.raw`\{[^{}]*\b${name}\b(?!\s*[:=])[^{}]*\}\s*(?::[^=\n]+)?=\s*\(?(?:${source}${body ? `|${body}\\b` : ''})`).test(before)) : !!field[2];
        return given && !new RegExp(String.raw`\bif\s*\([^{;]*\b${name}\b|typeof[^;\n]*\b${name}\b|\b${name}\b\s*(?:\?\?|\|\|)`).test(before);
      };
      if (!values.every(missing)) continue;
      out.push(finding(rule, u.file, c.line, `If a request leaves out \`${values[0]}\`, Prisma ignores the filter and ${/delete/.test(c.name) ? 'deletes' : 'changes'} every row of every person.`, 'Check the value first (`if (!userId) return res.status(400).end()`, or a zod schema), and take the owner from the session and not from the request.'));
    }
  });
  return out;
}

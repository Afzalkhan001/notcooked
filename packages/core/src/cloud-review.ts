// Questions about cloud settings that are often right and sometimes ruinous. Nobody can tell from the files which it is,
// so they go on the reading list of an audit and never count as findings.
import type { ProjectGraph } from './graph.js';
import { isPractice, known, resources, statements, texts } from './infra.js';
import { get, str } from './parse/config.js';
import type { ReviewItem } from './review.js';
import { flowOf } from './rules/taint.js';
import type { Finding } from './types.js';
import { isTestFile } from './util.js';

const MANY_SECRETS = /^(?:\*|s3:\*|s3:get(?:object)?\*?|secretsmanager:(?:\*|getsecretvalue)|ssm:(?:\*|getparameters?\w*\*?)|dynamodb:\*|kms:(?:\*|decrypt))$/;

export function cloudQuestions(graph: ProjectGraph, findings: Finding[] = []): ReviewItem[] {
  const out: ReviewItem[] = [];
  const asked = new Set<string>();
  /** One question per cause: ten roles with the same habit need one answer. */
  const ask = (cause: string, file: string, line: number, what: string, why: string, question: string, weight: number) => {
    if (asked.has(cause) || isPractice(file) || findings.some((f) => f.file === file && Math.abs(f.line - line) < 3)) return;
    asked.add(cause);
    out.push({ file, line, endLine: line, what, topics: ['cloud'], why, questions: [question], weight });
  };

  for (const s of statements(graph)) {
    if (!s.allow) continue;
    if (!s.trust && s.resources.includes('*') && s.actions.some((a) => MANY_SECRETS.test(a))) {
      const a = s.actions.find((x) => MANY_SECRETS.test(x))!;
      ask('wide', s.file, s.actionLine, `the permission ${a} on everything`, 'It lets one key or role read more than one app needs.', 'Which buckets, tables or secrets does this app really need? If its key leaks, everything in this account that the line covers leaks with it. Name them one by one.', 62);
    }
    const wide = s.trust ? s.conditions.flatMap((c) => c.values).find((v) => /^repo:[\w.-]+\/\*/.test(v)) : undefined;
    if (wide) ask('repos', s.file, s.line, `who may use this role: ${wide}`, 'It trusts every repository of the organisation.', 'May every repository, including old ones and those of new colleagues, deploy with this role? Name the repository and the branch.', 60);
    if (s.trust && !s.conditions.length && s.principals.some((p) => /^aws:(?:arn:aws:iam::\d{12}:root|\d{12})$/.test(p))) ask('account', s.file, s.line, 'who may use this role: a whole other AWS account', 'It trusts everybody in that account.', 'Whose account is this? If it belongs to a supplier, ask for an `sts:ExternalId` condition, so that no other customer of theirs can use the role through them.', 58);
  }

  for (const r of resources(graph)) {
    if (r.data) continue;
    if (/cognitouserpool$/.test(r.id) && /admin|internal|staff|employee|backoffice/i.test(`${r.name} ${str(known(graph, r, get(r.body, 'name')))}`) && !get(r.body, 'admin_create_user_config')) ask('signup', r.file, r.line, `the user pool ${r.name}`, 'It looks like it is for your own people, and Cognito lets strangers sign up unless this is switched off.', 'Can anyone create an account here? Set `admin_create_user_config` so that only you can add people.', 72);
    if (/^azuread_application/.test(r.kind) && /AzureADMultipleOrgs|AzureADandPersonalMicrosoftAccount/.test(texts(graph, r, get(r.body, 'sign_in_audience')).join()) && !comparesTenant(graph)) ask('tenant', r.file, get(r.body, 'sign_in_audience')!.line, `the sign-in of ${r.name}`, 'It accepts Microsoft accounts of every company.', TENANT, 70);
    if (/^google_cloud_run(?:_v2)?_service$/.test(r.kind) && !/service_?account/i.test(graph.read(r.file))) ask('default-account', r.file, r.line, `the service ${r.name}`, 'It runs as the default account of the project, because no account of its own is named.', 'What may the default account do in this project? In many projects it may edit everything, so a hole in this one service would open the rest. Give the service an account of its own.', 56);
  }

  const flow = flowOf(graph);
  for (const [file, f] of graph.files) {
    if (!['ts', 'tsx', 'js', 'py'].includes(f.lang) || isTestFile(file)) continue;
    const lines = flow.linesOf(file);
    const line = (re: RegExp) => lines.findIndex((l) => re.test(l)) + 1;
    const common = line(/login\.microsoftonline\.com\/(?:common|organizations)\b|\btenantId\s*:\s*['"](?:common|organizations)['"]/);
    if (common && !comparesTenant(graph)) ask('tenant', file, common, 'the Microsoft sign-in', 'It accepts accounts of every company, not only yours.', TENANT, 70);
    const linking = line(/\ballowDangerousEmailAccountLinking\s*:\s*true/);
    if (linking) ask('linking', file, linking, 'the sign-in setting allowDangerousEmailAccountLinking', 'It joins two accounts because they have the same email address.', 'Does every sign-in service you offer prove that the address belongs to the person? If one does not, anybody can create an account there with a customer’s address and land in their account.', 74);
    const preview = line(/\bVERCEL_ENV\b[^\n]*(?:!==?\s*['"]production|={2,3}\s*['"]preview)/);
    if (preview && /auth|session|login|signin|user/i.test(lines.slice(preview - 1, preview + 4).join(' ')) && /\breturn\b|\bskip|\bbypass|\bnext\s*\(/.test(lines.slice(preview - 1, preview + 4).join(' '))) ask('preview', file, preview, 'the sign-in in preview versions', 'It behaves differently outside production.', 'Who can open your preview addresses, and which database do they use? If it is the real one, the preview is an open door to it.', 64);
  }
  fileDatabase(graph, ask);
  return out;
}

const TENANT = 'Which companies may sign in? Compare the `tid` in the token with a list of your own. Without that, anybody with any Microsoft work account counts as signed in.';
const comparesTenant = (graph: ProjectGraph) => [...graph.files].some(([file, f]) => ['ts', 'tsx', 'js', 'py'].includes(f.lang) && /(?:\btid\b|\btenantId\b|\btenant_id\b|['"]tid['"]\]?)[^\n]{0,40}(?:[!=]==?|!=|\bin\b|includes|has\()|(?:includes|has)\(\s*[\w.?]*\b(?:tid|tenantId)\b/.test(graph.read(file)));

/** A database in a file, on a host that starts with empty disks after every deploy. */
function fileDatabase(graph: ProjectGraph, ask: (cause: string, file: string, line: number, what: string, why: string, question: string, weight: number) => void): void {
  const names = [...graph.files.keys()].filter((f) => !isPractice(f));
  const host = names.find((f) => {
    const m = /(?:^|\/)(railway\.(?:json|toml)|render\.ya?ml|fly\.toml|Procfile|vercel\.json|netlify\.toml|app\.ya?ml)$/.exec(f)?.[1];
    if (!m) return false;
    const text = graph.read(f);
    if (/^app\.ya?ml$/.test(m) && !/^\s*runtime:/m.test(text)) return false;
    return !/^\s*disk:|^\s*\[+mounts\]+|^\s*mounts:|volume/im.test(text);
  });
  if (!host) return;
  for (const file of names) {
    if (isTestFile(file) || /(^|\/)(?:scripts?|migrations?|seeds?)\//.test(file)) continue;
    const text = /\.(?:[cm]?[jt]s|py)$/.test(file) ? flowOf(graph).linesOf(file).join('\n') : /\.prisma$/.test(file) ? graph.read(file) : '';
    const m = /(?:new\s+(?:sqlite3\.)?Database\(\s*|sqlite3\.connect\(\s*|\burl\s*[:=]\s*|create(?:_async)?_engine\(\s*|SQLALCHEMY_DATABASE_URI['"\]]*\s*=\s*|DATABASE_URL\s*=\s*)f?['"`]((?:file:|sqlite(?:\+\w+)?:\/\/\/)?[\w./-]+\.(?:db|sqlite3?))['"`]/.exec(text);
    if (!m || /^\/(?:data|mnt|var\/lib|volume)/.test(m[1]!.replace(/^(?:file:|sqlite(?:\+\w+)?:\/\/\/)/, ''))) continue;
    ask('file-database', file, text.slice(0, m.index).split('\n').length, `the database file ${m[1]!.replace(/^(?:file:|sqlite(?:\+\w+)?:\/\/\/)/, '')}`, `It is an ordinary file, and ${host} shows a host that usually starts with an empty disk after each deploy.`, 'Is this file still there after the next deploy? If nobody added a lasting disk, all data is gone each time. Use a hosted database, or mount a volume and put the file there.', 78);
    return;
  }
}

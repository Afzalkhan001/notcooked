// Commands that empty or drop a database, and whether a pipeline runs them on a real one. Part of data-wipe.

/** The rest of one command. It has an end, because minified lines have none. */
const REST = String.raw`[^&|;\n]{0,300}`;
/** Commands that empty or drop a database, or take back every migration, which drops all tables too. */
export const WIPES = new RegExp(
  [
    String.raw`\bprisma\s+migrate\s+reset\b`,
    String.raw`\bprisma\s+db\s+push\b${REST}--(?:force-reset|accept-data-loss)\b`,
    String.raw`\bsupabase\s+db\s+reset\b`,
    String.raw`\bartisan\s+(?:migrate:(?:fresh|refresh|reset)|db:wipe)\b`,
    String.raw`\b(?:rails|rake)\s+db:(?:drop|reset|purge|schema:load|migrate:reset|migrate\s+VERSION=0\b)`,
    String.raw`\bsequelize(?:-cli)?\s+db:(?:drop|migrate:undo:all)\b`,
    String.raw`\btypeorm\s+(?:${REST}\s)?schema:drop\b`,
    String.raw`\bmikro-orm\s+(?:schema|migration):(?:fresh|drop)\b`,
    String.raw`\bace\s+(?:migration:(?:fresh|refresh|reset)|db:wipe)\b`,
    String.raw`\bmanage\.py\s+(?:flush|reset_db|migrate\s+\w+\s+zero)\b`,
    String.raw`\balembic\b${REST}\sdowngrade\s+base\b`,
    String.raw`\bflask\b${REST}\sdb\s+downgrade\s+base\b`,
    String.raw`\bknex\b${REST}\bmigrate:rollback\b${REST}--all\b`,
    String.raw`\bdropdb\s+\S`,
    String.raw`\bdotnet\s+ef\s+database\s+(?:drop\b${REST}(?:\s-f\b|--force\b)|update\s+0\b)`,
    String.raw`\bmix\s+ecto\.(?:drop|reset)\b`,
    String.raw`\bdoctrine:(?:database|schema):drop\b${REST}--force\b`,
    String.raw`\bflyway(?::clean|Clean|\b${REST}\sclean)\b`,
    String.raw`\bliquibase\b${REST}\s(?:drop-all|dropAll)\b`,
    String.raw`\bdbmate\b${REST}\sdrop\b`,
    String.raw`\bgoose\b${REST}\s(?:reset|down-to\s+0)\b`,
    String.raw`\bmigrate\s+-(?:path|source|database)\b${REST}\s(?:drop|down\s+-all)\b`,
    String.raw`\bheroku\s+pg:reset\b`,
    String.raw`\bfirebase\s+firestore:delete\b${REST}--all-collections\b`,
    String.raw`\bdrizzle-kit\s+push\b${REST}--force\b`,
    String.raw`\b(?:psql|mysql|mariadb|sqlcmd|mongosh?)\b${REST}\s(?:DROP|drop)\s+(?:SCHEMA|schema|DATABASE|database)\s+\w`,
    String.raw`\bmongosh?\b${REST}\.dropDatabase\b`,
  ].join('|'),
);

/** Quotes, commas and brackets become spaces, so `["npx", "prisma", "migrate", "reset"]` reads like a command. Every place stays the same. */
export const plain = (text: string): string => text.replace(/["',[\]]/g, ' ');

/** The command for a message: without addresses and passwords, and a long one without its middle. */
export function shown(command: string): string {
  const words = command
    .trim()
    .replace(/(--?\w*pass\w*[=\s]+)\S+/gi, '$1…')
    .split(/\s+/)
    .map((word) => (/:\/\/|@|\w*(?:pass|secret|token)\w*=|^-p(?!ath$)\S/i.test(word) ? '…' : word));
  const text = words.join(' ');
  return words.length < 4 || text.length <= 60 ? text : `${words[0]} … ${words.slice(-2).join(' ')}`;
}
/** Code that empties a collection or table. */
export const EMPTIES = /\.recursiveDelete\s*\(|\.deleteMany\s*\(\s*(?:\{\s*\})?\s*\)|\bTRUNCATE\s+(?:TABLE\s+)?["`\w]|\bDROP\s+(?:TABLE|DATABASE|SCHEMA)\s+["`\w]|\.dropDatabase\s*\(|\bflush_?all\s*\(|\.objects\s*\.\s*all\s*\(\s*\)\s*\.\s*delete\s*\(|\bquery\s*\(\s*\w+\s*\)\s*\.\s*delete\s*\(\s*\)/gi;
/** Things that are meant to be thrown away at a restart. */
export const THROWAWAY = /session|cache|token|lock|temp|tmp|queue|presence|online|socket|heartbeat|nonce|otp|draft/i;
export const DEV_ONLY = /(?:==|\bin\b)[^\n]{0,20}['"](?:dev|test|local|demo|staging)|!==?\s*['"]prod|\bTESTING\b|\bDEBUG\b|is_?(?:dev|test|local|demo)|EMULATOR|readline|\bprompt\s*\(|\binput\s*\(|\bconfirm/i;
/** SQL is written in strings; method calls are not. */
export const isSql = (found: string): boolean => /^(?:TRUNCATE|DROP|DELETE)/i.test(found);

// ---------------------------------------------------------------------------
// Pipelines
// ---------------------------------------------------------------------------

export const PIPELINE = /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$|(^|\/)(?:\.gitlab-ci|azure-pipelines[\w.-]*|bitbucket-pipelines|cloudbuild[\w.-]*|buildspec[\w.-]*)\.ya?ml$|(^|\/)\.circleci\/config\.ya?ml$|(^|\/)Jenkinsfile$/;

export interface Job {
  /** Where its text starts in the file. */
  at: number;
  text: string;
  /** What stands above all jobs: when the pipeline runs, and variables for everybody. */
  shared: string;
}

/** The jobs of a pipeline. A file whose jobs cannot be told apart is one job. */
export function jobsOf(file: string, text: string): Job[] {
  const github = /(^|\/)\.github\//.test(file);
  const start = github ? /^jobs:[^\n]*\n/m.exec(text) : null;
  const from = start ? start.index + start[0].length : 0;
  const indent = start ? /^(?:[ \t]*\n)*([ \t]+)/.exec(text.slice(from))?.[1] : /\.gitlab-ci/.test(file) ? '' : undefined;
  if (indent === undefined) return [{ at: 0, text, shared: '' }];
  const names = [...text.slice(from).matchAll(new RegExp(`^${indent}[\\w."'-][^\\n]*:[ \\t]*$`, 'gm'))].map((m) => from + m.index);
  const shared = text.slice(0, names[0] ?? from);
  return names.map((at, i) => ({ at, text: withoutAsked(text.slice(at, names[i + 1] ?? text.length)), shared }));
}

const ASKED = /^\s*(?:- )?if:[^\n]*\binputs\./m;
/** Without the steps that run only when somebody asked for them. Every place stays the same. */
const withoutAsked = (job: string) => (ASKED.test(job) ? job.replace(/^([ \t]*)- (?:(?!^\1- )[\s\S])*/gm, (step) => (ASKED.test(step) ? step.replace(/[^\n]/g, ' ') : step)) : job);

/** Names of places and jobs where the live data is not. */
export const TRY_OUT = /(?:^|[\W_])(?:tests?|testing|ci|staging|stage|preview|dev|development|sandbox|local|qa|uat|demo|e2e|review|ephemeral)(?:[\W_]|$)/i;
/** A database on the machine of the pipeline itself … */
const OWN_DATABASE = /^\s+services:|(?:DATABASE|DB|POSTGRES|PG|MYSQL|MONGO|DSN)\w*["']?\s*[:=][^\n]*(?:localhost|127\.0\.0\.1|sqlite|:memory:)|\bsupabase\s+start\b|\b(?:minikube\s+start|k3d\s+cluster|kind\s+create)\b/im;
/** … unless a tunnel stands behind that address. */
const TUNNEL = /cloud[-_]sql[-_]proxy|\bssh\b[^\n]*\s-L\b|\bport-forward\b|\bssm\s+start-session\b/;
/** Files whose commands run when the app is built, released or started. */
const STARTS_APP = /(^|\/)(?:Dockerfile[\w.-]*|[\w.-]*\.Dockerfile|Procfile|railway\.(?:json|toml)|render\.ya?ml|vercel\.json|netlify\.toml|fly\.toml|nixpacks\.toml|(?:docker-?)?(?:entrypoint|start|deploy|release|build)[\w.-]*\.sh)$/i;

/** Also containers of the live app: a Compose file that says so in its name, or a manifest for Kubernetes that is not for a try-out. */
export function startsApp(file: string, read: () => string): boolean {
  if (TRY_OUT.test(file)) return false;
  if (STARTS_APP.test(file)) return true;
  if (!/\.ya?ml$/.test(file)) return false;
  if (/(^|\/)(?:docker-)?compose[\w.-]*$/.test(file)) return /[.-](?:prod|production|live)\b/.test(file);
  const text = read();
  return /^kind:\s*["']?(?:Deployment|StatefulSet|Job|CronJob|Pod)\b/m.test(text) && !TRY_OUT.test(/^\s+namespace:\s*(\S+)/m.exec(text)?.[1] ?? '');
}

const DEPLOYS = /\baws\s+(?:ecs|lambda|deploy|apprunner|eks)\b|\baz\s+(?:deployment|webapp|containerapp|functionapp)\b|\bgcloud\s+(?:run|app|builds|functions)\b|\bkubectl\b|\bhelm\s+upgrade\b|\bfly(?:ctl)?\s+deploy\b|\bvercel\b[^\n]*--prod\b|\brailway\s+up\b|\bterraform\s+apply\b|\bssh\s/;

/** Does this job work on the database of the live app? Undecided counts as no. */
export function onRealDatabase(file: string, job: Job): boolean {
  const all = `${job.shared}\n${job.text}`;
  if (OWN_DATABASE.test(all) && !TUNNEL.test(all)) return false;
  const environment = /^\s+environment:\s*(?:\{?\s*name:\s*)?["']?([\w-]+)/m.exec(job.text)?.[1];
  const title = /^[^\n]*/.exec(job.text)![0];
  if (TRY_OUT.test(environment ?? title)) return false;
  // Somebody who starts it by hand means it, if it is not a deploy, or if the job asks.
  const byHand = /^on:/m.test(job.shared) && !/\b(?:push|schedule|release|workflow_run|pull_request)\b/.test(job.shared);
  if ((byHand && !/deploy|release|publish/i.test(file + title)) || ASKED.test(job.text.split(/^\s+steps:/m)[0]!)) return false;
  // A secret address is a real one, if it does not say that it is for tests.
  const secrets = [...all.matchAll(/secrets\.(\w*(?:DATABASE|DB|POSTGRES|SUPABASE|MYSQL|MONGO|DIRECT)\w*)/gi)].map((m) => m[1]!);
  if (secrets.length) return secrets.some((s) => !TRY_OUT.test(s));

  return /^(?:prod|production|live)\b/i.test(environment ?? '') || (DEPLOYS.test(job.text) && !TRY_OUT.test(file) && /deploy|release|publish|prod/i.test(`${file}\n${job.text}`));
}

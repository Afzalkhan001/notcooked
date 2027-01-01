// Code that starts itself again through its own output, so it never ends and every round costs money: rows that change
// themselves, files saved where new files start the function, alarms that set the next alarm.
import { maskComments, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { commands, flag, isPractice, resources } from '../infra.js';
import { get, items, type Node, readJson, str } from '../parse/config.js';
import type { Finding } from '../types.js';
import { branches, chain } from './branches.js';
import { closing } from './expressions.js';
import { callsTo, eachUnit } from './injection.js';
import { fileLoops } from './loops/files.js';
import { CHANGES, dotted, inFull, stops } from './loops/guards.js';
import { isHandler, isSame, READS, sources } from './loops/triggers.js';
import { finding, type Rule } from './rule.js';
import { columns } from './stored.js';

const TABLE_WRITE = /(?<![\w$])(PutCommand|UpdateCommand|PutItemCommand|UpdateItemCommand|put_item|update_item|(?<=\.\s*)(?:put|update))\s*\(/g;
const fixed = (e: string) => /^\s*(['"`])([^'"`$]+)\1\s*$/.exec(e)?.[2];

/** A function that starts for every change in a table of DynamoDB, and changes the same table. */
function tableLoops(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  const all = sources(graph).filter((s) => s.what === 'dynamodb');
  if (!all.length) return;
  eachUnit(graph, /PutCommand|UpdateCommand|ItemCommand|put_item|update_item|\bTableName\b/, true, (flow, u) => {
    const file = flow.text(u.file);
    const mine = isPractice(u.file) || !READS.dynamodb.test(file) ? [] : all.filter((s) => (s.handler ? isHandler(s, u.file) : [...s.env.keys()].some((k) => file.includes(k))));
    for (const c of mine.length ? callsTo(flow, u, TABLE_WRITE) : []) {
      // `table = boto3.resource("dynamodb").Table(os.environ["TABLE"])`
      const owner = /item$/.test(c.name) ? /([\w.]+)\s*\.\s*$/.exec(u.text.slice(Math.max(0, c.at - 200), c.at))?.[1] : undefined;
      const table = [...columns(c.args, u.lang, 0)].find((x) => /^TableName$/i.test(x.field))?.value ?? (owner && /\bTable\(([\s\S]*)\)/.exec(inFull(flow, u, owner))?.[1]) ?? '';
      const target = dotted(inFull(flow, u, table));
      const same = mine.find((s) => [...s.env].some(([k, v]) => target.includes(k) && isSame(s, v)) || s.ids.includes(fixed(target) ?? ''));
      if (!same || same.filters.length || /removed/i.test(same.events) || !CHANGES.test(inFull(flow, u, c.args)) || stops(flow, u, u.text, c.at, c.args)) continue;
      out.push(finding(rule, u.file, c.line, 'This function runs for every change in a table, and changes the same table. Each change starts the function again, without end, and AWS does not stop this kind of loop. You pay for every round.', 'Write to another table, or compare the old and the new item first and return when nothing that matters has changed.'));
      break;
    }
  });
}

/** Without the code of the function, the name of a setting has to do: `OUTPUT_BUCKET` is the bucket that starts it. */
function settingLoops(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  const files = [...graph.files.keys()];
  const seen = new Set<Node>();
  for (const s of sources(graph)) {
    if (s.filters.length || /Removed/.test(s.events) || (s.handler && files.some((f) => isHandler(s, f)))) continue;
    for (const [name, v] of s.env) {
      if (seen.has(v) || !isSame(s, v) || !/(?:^|_)(?:OUT|OUTPUT|DEST|DESTINATION|TARGET|RESULTS?|PROCESSED|THUMB\w*|RESIZED)(?:_|$)/i.test(name.replace(/([a-z\d])([A-Z])/g, '$1_$2'))) continue;
      seen.add(v);
      out.push(finding(rule, v.file ?? s.file, v.line, `New entries in \`${s.ids[0]}\` start this function, and \`${name}\` tells it to save its results in the same place. Each result starts the function again, and you pay for every round.`, 'Give the results a place of their own, or start the function only for one folder (a prefix such as `incoming/`).', 'medium'));
    }
  }
}

/** Firestore and the Realtime Database. Google does not stop these loops. */
function documentLoops(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  const TRIGGER = /\b(?:onDocument(?:Written|Updated)\w*|onValue(?:Written|Updated)|onWrite|onUpdate)\s*(?:<[^()]*?>)?\(|@(?:\w+\.)?on_(?:document_(?:written|updated)\w*|value_(?:written|updated))\(/g;
  eachUnit(graph, /onDocument|onValue|onWrite|onUpdate|on_document_|on_value_/, true, (flow, u) => {
    if (isPractice(u.file) || !/firebase/.test(flow.text(u.file))) return;
    for (const c of callsTo(flow, u, TRIGGER)) {
      const [from, to] = u.lang === 'py' ? [c.end, u.text.length] : [c.at, c.end];
      // Older functions name the place before the trigger: `document('users/{id}').onUpdate(…)`.
      const head = /on(?:Write|Update)\b/.test(c.name) ? chain(u.text, c.at, c.at)[0] : c.args.slice(0, 300);
      const folder = /['"`]\/?([\w/{}$-]*\{[\w/{}$-]*)['"`]/.exec(head)?.[1]?.split('/').at(-2);
      for (const w of u.text.slice(from, to).matchAll(/\.\s*(?:update|set)\s*\(/g)) {
        const at = from + w.index;
        const before = chain(u.text, at, at)[0].trim();
        const value = u.text.slice(at, closing(u.text, at + w[0].length - 1));
        const direct = /(?:\bafter|\bbefore|\bdata|\bsnap(?:shot)?|\bsnap)\s*[?!]*\.\s*ref(?:erence)?\s*(?:\.\s*child\([^()]*\)\s*)*$/.test(before);
        const byName = !!folder && new RegExp(`['"\`/]${folder}['"\`/]`).test(before) && /\bparams\b|\b(?:after|before|data|snap\w*)\s*[?!]*\.\s*id\b/.test(inFull(flow, u, /(?:doc|document|ref)\(([^()]*)\)\s*$/.exec(before)?.[1] ?? '')) && /(?:doc|document|ref|child)\([^()]*\)\s*$/.test(before);
        if ((!direct && !byName) || !CHANGES.test(inFull(flow, u, value.slice(value.indexOf('(')))) || stops(flow, u, u.text.slice(from, to), w.index, before + value)) continue;
        out.push(finding(rule, u.file, flow.line(u, at + /^[.\s]*/.exec(w[0])![0].length), 'This function runs whenever the document changes, and then changes the same document with a value that is new each time. So it starts itself again, without end, and you pay for every round.', 'Compare the old and the new document first and return when nothing that matters has changed, or write to another document.'));
        break;
      }
    }
  });
}

/** `images/{name}` also takes in what is written to `images/{name}-small`. */
const takesIn = (trigger: string, output: string) => !!trigger && !/%/.test(trigger + output) && new RegExp(`^${trigger.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^{}]*\}/g, '.+')}$`, 'i').test(output.replace(/\{[^{}]*\}/g, 'x'));
const AZURE = ['This Azure function runs for everything new in this place, and its result is saved where it starts the function again. That goes on without end, and you pay for every round.', 'Save the result in another place, for example `images-small/{name}` instead of `images/{name}-small`.'] as const;

function bindingLoops(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  /** `images/{name}`, or `shop orders` for a database and a container, and the account it is in. */
  const placeOf = (args: string) => ['connection', 'path', 'database_?name', '(?:container|collection|queue)_?name'].map((k) => new RegExp(`\\b${k}\\s*[:=]\\s*['"\`]([^'"\`]*)`, 'i').exec(args)?.[1] ?? '').join(' ').trim();
  eachUnit(graph, /storageBlob|cosmosDB|storageQueue|serviceBusQueue|_trigger\b/, true, (flow, u) => {
    if (isPractice(u.file)) return;
    const file = flow.text(u.file);
    for (const c of callsTo(flow, u, /\bapp\.(?:storageBlob|cosmosDB|storageQueue|serviceBusQueue)\(|@\w+\.(?:blob|cosmos_db|queue|service_bus_queue)_trigger\(/g)) {
      const kind = /(?:storageBlob|cosmosDB|storageQueue|serviceBusQueue|blob|cosmos_db|service_bus_queue|queue)(?=$|_trigger)/.exec(c.name)![0];
      // For files, only a look at the name ends this. Elsewhere any condition can.
      if ((/blob/i.test(kind) ? /\bif\b[^\n]*(?:includes|endsWith|startsWith|endswith|startswith|test|match|\bin\b)/ : /\bif\b|\.filter\(|\?[^.?]/).test(u.text)) continue;
      for (const o of file.matchAll(new RegExp(`(?:(?:const|let|var)\\s+([\\w$]+)\\s*=\\s*)?(?:\\boutput\\.${kind}|@\\w+\\.${kind}_output)\\(`, 'g'))) {
        const args = file.slice(o.index + o[0].length, closing(file, o.index + o[0].length - 1));
        const mine = (u.lang === 'py' ? u.text : c.args).includes(args) || (!!o[1] && new RegExp(`\\b${o[1]}\\b`).test(c.args));
        if (mine && takesIn(placeOf(c.args.replace(args, '')), placeOf(args))) out.push(finding(rule, u.file, file.slice(0, o.index).split('\n').length, ...AZURE));
      }
    }
  });
  for (const file of graph.files.keys()) {
    if (!/(^|\/)function\.json$/.test(file) || isPractice(file)) continue;
    const list = items(readJson(graph.read(file)), 'bindings');
    const on = list.find((n) => str(n, 'type') === 'blobTrigger');
    const back = on && list.find((n) => str(n, 'type') === 'blob' && str(n, 'direction') === 'out' && str(n, 'connection') === str(on, 'connection') && takesIn(str(on, 'path'), str(n, 'path')));
    if (back) out.push(finding(rule, file, back.line, ...AZURE));
  }
}

/** Cloudflare Durable Objects: an alarm that is set again at once, or each time the object wakes up. */
function alarmLoops(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  eachUnit(graph, /\bsetAlarm\b/, true, (flow, u) => {
    const start = /^(?:constructor|onStart)$/.test(u.name ?? '');
    if (isPractice(u.file) || (!start && u.name !== 'alarm') || /getAlarm|deleteAlarm/.test(u.text)) return;
    for (const c of callsTo(flow, u, /\.\s*setAlarm\s*\(/g)) {
      const delay = /^\s*(?:Date\.now\(\)|new Date\(\))\s*(?:\+\s*([\d_]+(?:\s*\*\s*[\d_]+)*)\s*)?$/.exec(inFull(flow, u, c.args));
      const wait = delay && (delay[1] ?? '0').replace(/_/g, '').split('*').reduce((a, n) => a * Number(n), 1);
      const caught = [...u.text.slice(0, c.at).matchAll(/\bcatch\s*(?:\([^()]*\)\s*)?\{/g)].some((m) => closing(u.text, m.index + m[0].length - 1) > c.at);
      if (caught || [...branches(u.text, c.at, 'js')].length || (!start && (wait === null || wait > 5000))) continue;
      out.push(finding(rule, u.file, c.line, start ? 'This sets an alarm every time the object starts. The alarm wakes the object, which starts it again and sets the next alarm, so every object you ever made keeps running and is paid for.' : 'This alarm sets itself again for right now, every time. It never stops, and every object you ever made keeps running and is paid for.', start ? 'Set the alarm only when none is waiting: `if ((await this.ctx.storage.getAlarm()) === null)`, and not at all when there is nothing left to do.' : 'Set the next alarm only while there is work left, and minutes ahead instead of now.', start ? 'medium' : 'high'));
      break;
    }
  });
}

/** Postgres: a trigger on a table whose function updates the same table. */
function sqlLoops(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  const bare = (s: string) => s.replace(/"/g, '').replace(/^public\./i, '').toLowerCase();
  const functions = new Map<string, { file: string; text: string; from: number; body: string }>();
  const triggers = new Map<string, { events: string; table: string; rest: string; fn: string }>();
  for (const file of [...graph.files.keys()].filter((f) => f.endsWith('.sql') && !isPractice(f)).sort()) {
    if (!/\btrigger\b/i.test(graph.read(file))) continue;
    const text = maskComments(graph.read(file), 'sql');
    for (const m of text.matchAll(/\bcreate\s+(?:or\s+replace\s+)?function\s+([\w."]+)\s*\([^$]*?(\$\w*\$)([\s\S]*?)\2|\bdrop\s+trigger\s+(?:if\s+exists\s+)?(\w+)\s+on\s+([\w."]+)|\bcreate\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger\s+(\w+)\s+(?:before|after)\s+([\w\s,"]+?)\s+on\s+([\w."]+)\s([^;]*?)execute\s+(?:function|procedure)\s+([\w."]+)/gi)) {
      if (m[1]) functions.set(bare(m[1]), { file, text, from: m.index + m[0].length - m[2]!.length - m[3]!.length, body: m[3]! });
      else if (m[4]) triggers.delete(`${m[4].toLowerCase()} ${bare(m[5]!)}`);
      else triggers.set(`${m[6]!.toLowerCase()} ${bare(m[8]!)}`, { events: m[7]!, table: bare(m[8]!), rest: m[9]!, fn: bare(m[10]!) });
    }
  }
  for (const t of triggers.values()) {
    const fn = functions.get(t.fn);
    if (!fn || !/\bupdate\b/i.test(t.events) || !/\beach\s+row\b/i.test(t.rest) || /\bwhen\b/i.test(t.rest) || /\bif\b|\bcase\b|trigger_depth|\btg_op\b|distinct\s+from|replication_role/i.test(fn.body)) continue;
    const watched = /\bupdate\s+of\s+([\w\s,"]+)/i.exec(t.events)?.[1]?.split(/,|\bor\b/i).map((c) => bare(c.trim()));
    // What stands in brackets, such as a second query, is not part of the statement itself.
    let body = fn.body;
    for (let i = 0; i < 4; i++) body = body.replace(/\([^()]*\)/g, (s) => s.replace(/[^\n]/g, ' '));
    for (const m of body.matchAll(/\bupdate\s+(?:only\s+)?([\w."]+)(?:\s+(?:as\s+)?(?!set\b)\w+)?\s+set\s+([^;]*?)(?:\bwhere\b([^;]*))?;/gi)) {
      if (bare(m[1]!) !== t.table || (m[3] && !/^\s*(?:\w+\.)*(\w+)\s*=\s*(?:new|old)\.\1\s*$/i.test(m[3]))) continue;
      const set = splitArgs(m[2]!).map((p) => bare(p.split('=')[0]!.trim()));
      if (watched && !set.some((c) => watched.includes(c))) continue;
      out.push(finding(rule, fn.file, fn.text.slice(0, fn.from + m.index).split('\n').length, `This runs after every update of \`${t.table}\`, and updates \`${t.table}\` itself. That starts it again, and again, until Postgres gives up with an error, so every update of this table fails.`, 'Use a `BEFORE UPDATE` trigger that sets the value on `NEW` (`NEW.updated_at := now();`) instead of a second `UPDATE`, or add `WHEN (pg_trigger_depth() = 0)` to the trigger.', 'medium'));
      break;
    }
  }
}

/** The brake that AWS has against loops, switched off. */
function brakesOff(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  const add = (file: string, line: number) => !isPractice(file) && out.push(finding(rule, file, line, 'AWS stops a function that keeps starting itself after about 16 rounds. This switches that off, so one mistake in the code can run, and cost money, until somebody notices.', 'Leave this out, or set it back to `Terminate`, unless the function is meant to start itself. If it is, give it a counter that ends it.', 'low'));
  for (const c of commands(graph)) if (/^allow$/i.test(flag(c.text, '--recursive-loop') ?? '')) add(c.file, c.line);
  for (const r of resources(graph)) {
    const loop = get(r.body, 'recursive_loop');
    if (!r.data && /(?:^|\.)allow$/i.test(loop?.text ?? '')) add(r.file, loop!.line);
  }
}
export const selfTrigger: Rule = {
  id: 'self-trigger-loop',
  family: 'slop',
  severity: 'high',
  title: 'A function starts itself again, without end',
  description: 'What the function saves or changes is the very thing that starts it. One upload or one change is enough to keep it running day and night, and the cloud bill grows with every round.',
  run({ graph }) {
    const out: Finding[] = [];
    fileLoops(this, graph, out);
    tableLoops(this, graph, out);
    settingLoops(this, graph, out);
    documentLoops(this, graph, out);
    bindingLoops(this, graph, out);
    alarmLoops(this, graph, out);
    sqlLoops(this, graph, out);
    brakesOff(this, graph, out);
    return out;
  },
};

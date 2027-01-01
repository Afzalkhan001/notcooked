// What starts a function when a file arrives or a row changes, as the files that set up the cloud say it: Terraform,
// CloudFormation, SAM, Serverless, CDK and the commands of Google Cloud.
import path from 'node:path';
import type { ProjectGraph } from '../../graph.js';
import { commands, flag, isPractice, type Resource, resources } from '../../infra.js';
import { get, items, type Node, readObject, readYaml, str, walk } from '../../parse/config.js';
import { closing } from '../expressions.js';

export interface Source {
  what: 's3' | 'dynamodb' | 'gcs';
  /** The names of the bucket or table that starts the function: in the files of the cloud, and its real one. */
  ids: string[];
  /** `^incoming/`, `.jpg$`, or `?` for a filter nobody can know from here. */
  filters: string[];
  events: string;
  env: Map<string, Node>;
  /** `src/resize.handler` at Amazon, the name of the function at Google. */
  handler: string;
  /** The folder with the code, when the files say it. */
  folder?: string;
  file: string;
}

const idOf = (n: Node | undefined): string => (n?.text ?? [...(n?.map?.values() ?? [])][0]?.text ?? '').replace(/^\$\{([^{}]*)\}$/, '$1').replace(/^(?:data\.)?(?:aws_(?:s3_bucket|dynamodb_table)|google_storage_bucket)\./, '').replace(/\.(?:id|bucket|arn|name|bucketName|tableName|bucket_name|table_name|stream_arn|StreamArn|Arn)$/, '');
/** Does this setting hold the name of the place that starts the function? */
export const isSame = (s: Source, v: Node): boolean => s.ids.includes(idOf(v));

/** `filename = data.archive_file.shrink.output_path`, `CodeUri: src/shrink/`, `Code.fromAsset('lambdas/shrink')`. */
function folderOf(graph: ProjectGraph, r: Resource): string | undefined {
  const from = path.posix.dirname(r.file);
  const inside = (p: string) => {
    const at = path.posix.normalize(path.posix.join(from, p.replace(/^\$\{path\.module\}\/?/, '')));
    const folder = at.replace(/\/$/, '');
    // A folder that is filled by a build step is not there.
    return [...graph.files.keys()].some((f) => folder === '.' || f.startsWith(`${folder}/`)) ? folder : undefined;
  };
  const zip = /\barchive_file\.([\w-]+)\./.exec(str(r.body, 'filename'))?.[1];
  const archive = zip ? resources(graph).find((x) => x.id === 'archivefile' && x.name === zip)?.body : undefined;
  if (archive) return str(archive, 'source_dir') ? inside(str(archive, 'source_dir')) : str(archive, 'source_file') ? inside(path.posix.dirname(str(archive, 'source_file'))) : undefined;
  const code = str(r.body, 'CodeUri') || (r.from === 'cloudformation' ? str(r.body, 'Code') : '');
  return code && !/^s3:/.test(code) ? inside(code) : undefined;
}

/** What starts the functions of AWS. */
export function sources(graph: ProjectGraph): Source[] {
  const out: Source[] = [];
  const all = resources(graph).filter((r) => !r.data && !isPractice(r.file));
  const envOf = (n: Node | undefined) => get(n, 'environment.variables')?.map ?? get(n, 'environment')?.map ?? new Map<string, Node>();
  const add = (what: Source['what'], from: Node | undefined, on: Node | undefined, fn: Node | undefined, file: string, folder?: string, realName = '') => {
    const filters: string[] = [];
    for (const { node, path: at } of on ? walk(on) : []) {
      const key = at.at(-1) ?? '';
      const kind = /^(?:filter_?)?(prefix|suffix)$/i.exec(key)?.[1] ?? (get(node, 'Name') && get(node, 'Value') ? str(node, 'Name') : '');
      const value = node.map ? get(node, 'Value') : node;
      if (/^(?:prefix|suffix)$/i.test(kind) && value?.text) filters.push(/[${}]|^(?:var|local|each)\./.test(value.text) ? '?' : /^p/i.test(kind) ? `^${value.text}` : `${value.text}$`);
      if (what === 'dynamodb' && /filter/i.test(key)) filters.push('?');
    }
    const id = idOf(from);
    if (!id) return;
    const made = all.find((r) => r.name === id && /^aws(?:s3bucket|dynamodbtable)$/.test(r.id))?.body;
    const named = realName || (what === 's3' ? str(made, 'bucket') || str(made, 'bucket_name') : str(made, 'name') || str(made, 'table_name'));
    out.push({ what, ids: [id, ...(named ? [named] : [])], filters, events: [...items(on, 'events'), ...items(on, 'event')].map((n) => n.text ?? '').join(' '), env: envOf(fn), handler: str(fn, 'handler'), folder, file });
  };
  for (const r of all) {
    const fnOf = (n: Node | undefined): [Node | undefined, string, string | undefined] => {
      const fn = all.find((x) => /lambdafunction$|serverlessfunction$/.test(x.id) && (n?.text ?? '').replace(/^.*aws_lambda_function\./, '').split('.')[0] === x.name);
      return [fn?.body, r.file, fn && folderOf(graph, fn)];
    };
    if (r.id === 'awss3bucketnotification') for (const n of items(r.body, 'lambda_function')) add('s3', get(r.body, 'bucket'), n, ...fnOf(get(n, 'lambda_function_arn')));
    else if (r.id === 'awss3bucket') for (const n of items(r.body, 'NotificationConfiguration.LambdaConfigurations')) add('s3', { line: r.line, text: r.name }, n, ...fnOf(get(n, 'Function')));
    else if (/lambdaeventsourcemapping$/.test(r.id) && /dynamodb|\.StreamArn$/.test(str(r.body, 'event_source_arn'))) add('dynamodb', get(r.body, 'event_source_arn'), r.body, ...fnOf(get(r.body, 'function_name')));
    else if (r.id === 'awsserverlessfunction') for (const e of get(r.body, 'Events')?.map?.values() ?? []) if (/^(?:S3|DynamoDB)$/.test(str(e, 'Type'))) add(str(e, 'Type') === 'S3' ? 's3' : 'dynamodb', get(e, 'Properties.Bucket') ?? get(e, 'Properties.Stream'), get(e, 'Properties'), r.body, r.file, folderOf(graph, r));
  }
  for (const r of all) {
    // CDK says it in a line of its own: `uploads.addEventNotification(EventType.OBJECT_CREATED, new LambdaDestination(fn), { prefix: 'in/' })`.
    if (r.from !== 'code' || !/function$/.test(r.id)) continue;
    const text = graph.read(r.file);
    const name = /([\w$.]+)\s*(?::[^=]+)?=\s*(?:new\s)?/.exec(graph.lines(r.file)[r.line - 1] ?? '')?.[1];
    for (const m of text.matchAll(/([\w$.]+)\.(?:addEventNotification|add_event_notification|addEventSource|add_event_source)\(/g)) {
      const args = text.slice(m.index + m[0].length, closing(text, m.index + m[0].length - 1));
      const source = /\b(S3|Dynamo)EventSource\(\s*([\w$.]+)/.exec(args);
      if (name !== (source ? m[1] : /LambdaDestination\(\s*([\w$.]+)/.exec(args)?.[1])) continue;
      const brace = args.indexOf('{');
      const on: Node = { line: r.line, map: new Map([['events', { line: r.line, text: args }], ...(brace < 0 ? [] : (readObject(args, brace, 1).map ?? []))]) };
      add(source?.[1] === 'Dynamo' ? 'dynamodb' : 's3', { line: r.line, text: source?.[2] ?? m[1]! }, on, r.body, r.file);
    }
  }
  for (const file of graph.files.keys()) {
    if (!/(^|\/)serverless(?:[.-][\w-]+)*\.ya?ml$/.test(file) || isPractice(file)) continue;
    for (const doc of readYaml(graph.read(file)))
      for (const fn of get(doc, 'functions')?.map?.values() ?? [])
        for (const e of items(fn, 'events')) {
          const env = new Map([...(get(doc, 'provider.environment')?.map ?? []), ...(get(fn, 'environment')?.map ?? [])]);
          const body: Node = { ...fn, map: new Map([...fn.map!, ['environment', { line: fn.line, map: env }]]) };
          const s3 = get(e, 's3');
          const stream = get(e, 'stream');
          // `bucket: photos` can be a short name for what stands under `provider.s3`.
          if (s3) add('s3', get(s3, 'bucket') ?? s3, s3, body, file, undefined, str(get(doc, 'provider.s3')?.map?.get(str(s3, 'bucket')), 'name'));
          else if (stream && /dynamodb|StreamArn/.test(JSON.stringify([...walk(stream)].map((x) => x.node.text)))) add('dynamodb', get(stream, 'arn') ?? stream, stream, body, file);
        }
  }
  return out;
}

/** What starts the functions of Google Cloud. Its buckets have no filters: every new file starts them. */
export function googleSources(graph: ProjectGraph): Source[] {
  const out: Source[] = [];
  const add = (handler: string, bucket: Node | undefined, events: string, env: Source['env'], file: string) => void (handler && idOf(bucket) && out.push({ what: 'gcs', ids: [idOf(bucket)], filters: [], events, env, handler, file }));
  for (const r of resources(graph)) {
    if (r.data || isPractice(r.file) || !/^googlecloudfunctions2?function$/.test(r.id)) continue;
    const on = get(r.body, 'event_trigger');
    const type = str(on, 'event_type');
    if (!/storage/.test(type)) continue;
    const filter = items(on, 'event_filters').find((f) => str(f, 'attribute') === 'bucket');
    add(str(r.body, 'build_config.entry_point') || str(r.body, 'entry_point') || str(r.body, 'name'), filter ? get(filter, 'value') : get(on, 'resource'), type, get(r.body, 'service_config.environment_variables')?.map ?? get(r.body, 'environment_variables')?.map ?? new Map(), r.file);
  }
  for (const c of commands(graph)) {
    const name = /\bgcloud\s+(?:(?:alpha|beta)\s+)?functions\s+deploy\s+([\w-]+)/.exec(c.text)?.[1];
    if (!name || c.shown || isPractice(c.file)) continue;
    const bucket = flag(c.text, '--trigger-bucket') ?? flag(c.text, '--trigger-resource') ?? /--trigger-event-filters[= ]["']?bucket=([\w.-]+)/.exec(c.text)?.[1];
    const event = flag(c.text, '--trigger-event') ?? /\bgoogle\.cloud\.storage\.[\w.]+/.exec(c.text)?.[0] ?? 'finalized';
    const env = new Map((flag(c.text, '--set-env-vars') ?? flag(c.text, '--update-env-vars') ?? '').split(',').flatMap((p) => (/=/.test(p) ? [[p.split('=')[0]!.trim(), { line: c.line, text: p.slice(p.indexOf('=') + 1).trim() }] as [string, Node]] : [])));
    add(flag(c.text, '--entry-point') ?? name, { line: c.line, text: (bucket ?? '').replace(/^gs:\/\//, '') }, event, env, c.file);
  }
  return out;
}

/** Is this the file that `handler: 'src/resize.handler'` names? */
export function isHandler(s: Source, file: string): boolean {
  const code = file.replace(/\.\w+$/, '');
  const named = s.handler.replace(/^\.?\//, '').replace(/\.\w+$/, '');
  return s.folder === undefined ? code.endsWith(named) : code === path.posix.join(s.folder, named);
}
/** Several functions can have a handler with the same name, and only one of them reads what the bucket or the table sends. */
export const READS = { s3: /\bRecords\b[\s\S]*\bs3\b|\bdetail\b[\s\S]*\bobject\b/, dynamodb: /\bRecords\b[\s\S]*(?:NewImage|OldImage|[.[{,]\s*['"]?dynamodb\b)/ };

// The libraries of file stores: which call stands for a bucket, a container or a file, and which one saves a file.
import type { Args, Evaluator } from './evaluate.js';
import { DEFAULT_BUCKET, Fields, type Frame, Place, text, Unknown, type Value } from './values.js';

/** `os.environ["PHOTOS"]` and `process.env.PHOTOS`: the name of the setting that says which storage account it is. */
const settingOf = (v: Value | undefined) => (v instanceof Unknown ? (/\benv(?:iron)?\.(\w+)$/.exec(v.trail)?.[1] ?? '') : '');

/** A client made with a class of Azure: `BlobServiceClient(account_url=…)`, `new BlockBlobClient(text, container, name)`. */
export function account(name: string, args: Args): Value | undefined {
  const kind = /^(Blob|Block|Append|Page)?(Blob|Container|Service)?(?:Service)?Client$/.exec(name);
  if (!kind || !/Blob|Container/.test(name)) return undefined;
  const given = settingOf(args.named('account_url') ?? args.named('conn_str') ?? args.get(0));
  if (/Service/.test(name)) return new Unknown('client', given);
  const container = args.named('container_name') ?? args.get(1);
  return container === undefined ? new Unknown() : new Place(container, /Container/.test(name) ? undefined : (args.named('blob_name') ?? args.get(2)), given);
}

/** A bucket, a container or a file that is taken from a client: `client.bucket(a).file(b)`, `service.get_blob_client(a, b)`. */
export function reach(v: Unknown | Place, name: string, args: Args): Value | undefined {
  const method = name.replace(/_/g, '').toLowerCase();
  const inside = v instanceof Place && v.name === undefined ? v : undefined;
  if (inside) return /^(?:file|blob|object|getblob|get(?:block|append|page)?blobclient)$/.test(method) ? new Place(inside.container, args.named('blob') ?? args.named('key') ?? args.get(0), inside.account) : undefined;
  if (v instanceof Place) return undefined;
  switch (method) {
    case 'bucket':
    case 'getbucket':
      return new Place(args.get(0) ?? DEFAULT_BUCKET);
    case 'object':
      return args.get(1) === undefined ? undefined : new Place(args.get(0) ?? null, args.get(1));
    case 'getcontainerclient':
      return new Place(args.named('container') ?? args.get(0) ?? null, undefined, v.account);
    case 'getblobclient':
      return new Place(args.named('container') ?? args.get(0) ?? null, args.named('blob') ?? args.get(1) ?? null, v.account);
    case 'fromconnectionstring':
      return account(v.trail.replace(/^.*\./, ''), args);
    default:
      return undefined;
  }
}

/** Calls that can save a file. */
export const SAVES_FILE = /(?:\.\s*|(?<![\w$.]))(?:PutObjectCommand|CopyObjectCommand|Upload|putObject|copyObject|put_object|copy_object|put|save|createWriteStream|upload\w*)\s*\(/g;

/** Where this call saves its file. Undefined when it is something else, such as `player.save()`. */
export function savedAt(ev: Evaluator, f: Frame, name: string, before: string, code: string, at: number): Place | undefined {
  const args = ev.args(code, f, at);
  const on = before ? ev.value(before, f, at) : undefined;
  const place = on instanceof Place ? on : undefined;
  if (/^(?:put_?object(?:command)?|copy_?object(?:command)?|upload)$/i.test(name) && !(place && name === 'upload')) {
    // `new Upload({ client, params: { Bucket, Key, Body } })`
    const given = args.get(0);
    const params = given instanceof Fields && name === 'Upload' ? given.get('params') : given;
    const field = (key: string) => (params instanceof Fields ? params.get(key) : args.named(key));
    const container = place && !place.name ? place.container : field('Bucket');
    return container === undefined ? undefined : new Place(container, field('Key'));
  }
  if (/^upload_file(?:obj)?$/.test(name)) {
    const key = (i: number) => args.named('Key') ?? args.get(i);
    if (place) return place.name === undefined ? new Place(place.container, key(1)) : place;
    return new Place(args.named('Bucket') ?? args.get(1) ?? null, key(2));
  }
  if (!place || name === 'put_object') return undefined;
  if (place.name !== undefined) return place;
  // A bucket of Google: `bucket.upload('/tmp/a.jpg', { destination })`. A container of Azure: `container.upload_blob(name, data)`.
  if (name === 'upload') {
    const given = args.get(1);
    const to = given instanceof Fields ? given.get('destination') : undefined;
    return to instanceof Place ? to : text(to) === undefined ? undefined : new Place(place.container, to, place.account);
  }
  return /^upload(?:_blob|\w*Blob)$/.test(name) ? new Place(place.container, args.named('name') ?? args.get(0), place.account) : undefined;
}

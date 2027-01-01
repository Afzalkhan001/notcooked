// Databases, server logins and admin ports that the whole internet can reach, in any cloud and in compose files.
import type { ProjectGraph } from '../graph.js';
import { runs, flag, isLoopback, isPractice, known, manifests, origin, type Resource, resources, type Service, services, texts } from '../infra.js';
import { get, isFalse, isTrue, items, type Node, readYaml, str } from '../parse/config.js';
import type { Finding, Severity } from '../types.js';
import { flowOf } from './taint.js';
import { finding, type Rule } from './rule.js';

/** Ports that nobody outside should reach, with what answers there. */
const PORTS = new Map<number, string>([
  [22, 'the server login (SSH)'],
  [3389, 'remote desktop'],
  [3306, 'MySQL'],
  [5432, 'Postgres'],
  [5439, 'Redshift'],
  [1433, 'SQL Server'],
  [1521, 'Oracle'],
  [27017, 'MongoDB'],
  [6379, 'Redis'],
  [9200, 'Elasticsearch'],
  [9300, 'Elasticsearch'],
  [11211, 'Memcached'],
  [2375, 'the Docker control port'],
  [5984, 'CouchDB'],
  [9042, 'Cassandra'],
  [2379, 'etcd'],
  [10250, 'the Kubernetes node agent'],
]);

const OPEN = /^(?:0\.0\.0\.0\/0|::\/0|0{1,4}(?::0{1,4}){7}\/0|\*|any|internet|0\.0\.0\.0)$/i;
/** The whole internet, also when it is written as two halves. */
const open = (sources: string[]): boolean => sources.some((s) => OPEN.test(s.trim())) || (sources.includes('0.0.0.0/1') && sources.includes('128.0.0.0/1'));

interface Range {
  from: number;
  to: number;
}
const EVERY: Range = { from: 0, to: 65535 };
/** Databases and logins answer over TCP. Calls and games open wide ranges for UDP. */
const NOT_TCP = /^(?:icmp\w*|udp|esp|ah|ipip|1|17|58)$/i;

/** `22`, `20-25`, `*`. Undefined when it cannot be read. */
function range(text: string): Range | undefined {
  if (/^(?:\*|all|any|0-65535|1-65535)$/i.test(text.trim())) return EVERY;
  const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(text.trim());
  return m ? { from: Number(m[1]), to: Number(m[2] ?? m[1]) } : undefined;
}

interface Opening {
  file: string;
  line: number;
  ranges: Range[];
  note: string;
}

const whole = (r: Range) => r.to - r.from > 60000;
const inside = (ranges: Range[]) => [...PORTS].filter(([p]) => ranges.some((r) => p >= r.from && p <= r.to)).map(([p]) => p);

// ---------------------------------------------------------------------------
// Firewall rules
// ---------------------------------------------------------------------------

/** `dynamic "ingress" { for_each = [22, 80] content { from_port = ingress.value } }` as plain blocks. */
function dynamicBlocks(graph: ProjectGraph, r: Resource, name: string): Node[] {
  const out: Node[] = [];
  for (const d of items(r.body, 'dynamic')) {
    if (d.tag !== name) continue;
    const content = items(d, 'content')[0];
    const iterator = str(d, 'iterator') || name;
    for (const value of items(known(graph, r, get(d, 'for_each')))) {
      if (!content?.map) continue;
      const map = new Map<string, Node>();
      for (const [k, v] of content.map) {
        const fill = (n: Node): Node | undefined => {
          if (n.list) return { ...n, list: n.list.map(fill).filter((x) => x !== undefined) };
          const m = new RegExp(`^\\$?\\{?\\s*${iterator}\\.(?:value|key)(?:\\.(\\w+)|\\["(\\w+)"\\])?\\s*\\}?$`).exec(n.text ?? '');
          if (!m) return n;
          const found = m[1] || m[2] ? get(value, (m[1] ?? m[2])!) : value;
          return found && { ...found, line: n.line };
        };
        const filled = fill(v);
        if (filled) map.set(k, filled);
      }
      out.push({ line: d.line, map });
    }
  }
  return out;
}

function firewallRules(graph: ProjectGraph): Opening[] {
  const out: Opening[] = [];
  for (const r of resources(graph)) {
    if (r.data || isPractice(r.file)) continue;
    const text = (n: Node | undefined, key: string) => known(graph, r, get(n, key))?.text ?? '';
    const all = (n: Node, ...keys: string[]) => keys.flatMap((k) => texts(graph, r, get(n, k)));
    const put = (n: Node, ranges: Array<Range | undefined>, sourceKeys: string[]) => {
      const source = sourceKeys.map((k) => known(graph, r, get(n, k))).find((v) => v && open(items(v).map((x) => x.text ?? '')));
      const good = ranges.filter((x) => x !== undefined);
      if (good.length) out.push({ file: r.file, line: n.line || r.line, ranges: good, note: origin(r, source) });
    };

    // AWS
    if (/^aws(?:ec2|default)?securitygroup$/.test(r.id) || /securitygroup(?:rule|ingress|ingressrule)$/.test(r.id)) {
      const own = /(?:rule|ingress)$/.test(r.id);
      if (own && get(r.body, 'type') && !/^ingress$/i.test(text(r.body, 'type'))) continue;
      const rules = own ? [r.body] : [...items(r.body, 'ingress'), ...items(r.body, 'SecurityGroupIngress'), ...dynamicBlocks(graph, r, 'ingress')];
      for (const n of rules) {
        const keys = ['cidr_blocks', 'ipv6_cidr_blocks', 'cidr_ipv4', 'cidr_ipv6', 'CidrIp', 'CidrIpv6'];
        if (!open(all(n, ...keys))) continue;
        const protocol = text(n, 'protocol') || text(n, 'ip_protocol');
        if (NOT_TCP.test(protocol)) continue;
        const from = text(n, 'from_port');
        put(n, [/^(?:-1|all)$/i.test(protocol) ? EVERY : from ? range(`${Math.max(0, Number(from))}-${text(n, 'to_port') || from}`) : undefined], keys);
      }
    }

    // Azure
    if (/networksecurity(?:group|groups|rule|groupssecurityrules)$/.test(r.id)) {
      const rules = [...(/rules?$/.test(r.id) ? [r.body] : []), ...items(r.body, 'security_rule'), ...items(r.body, 'securityRules').map((n) => get(n, 'properties') ?? n), ...dynamicBlocks(graph, r, 'security_rule')];
      for (const n of rules) {
        if (!/^inbound$/i.test(text(n, 'direction')) || !/^allow$/i.test(text(n, 'access')) || NOT_TCP.test(text(n, 'protocol'))) continue;
        const keys = ['source_address_prefix', 'source_address_prefixes'];
        if (open(all(n, ...keys))) put(n, all(n, 'destination_port_range', 'destination_port_ranges').map(range), keys);
      }
    }

    // Google Cloud
    if (/^(?:google|gcp)computefirewall$/.test(r.id) && !/^egress$/i.test(text(r.body, 'direction')) && !isTrue(known(graph, r, get(r.body, 'disabled')))) {
      if (!open(all(r.body, 'source_ranges'))) continue;
      const ranges: Array<Range | undefined> = [];
      for (const a of [...items(r.body, 'allow'), ...items(r.body, 'allows')]) {
        if (NOT_TCP.test(text(a, 'protocol'))) continue;
        ranges.push(...(get(a, 'ports') ? all(a, 'ports').map(range) : [EVERY]));
      }
      put(r.body, ranges, ['source_ranges']);
    }

    // DigitalOcean and Hetzner
    if (/^digitaloceanfirewall$/.test(r.id)) for (const n of items(r.body, 'inbound_rule')) if (open(all(n, 'source_addresses')) && !NOT_TCP.test(text(n, 'protocol'))) put(n, [range(text(n, 'port_range') || 'all')], ['source_addresses']);
    if (/^hcloudfirewall$/.test(r.id)) for (const n of items(r.body, 'rule')) if (/^in$/.test(text(n, 'direction')) && open(all(n, 'source_ips')) && !NOT_TCP.test(text(n, 'protocol'))) put(n, [range(text(n, 'port') || 'any')], ['source_ips']);
  }

  // CDK
  const flow = flowOf(graph);
  for (const [file, rec] of graph.files) {
    if (!['ts', 'js', 'py'].includes(rec.lang) || isPractice(file) || !/aws[-_]cdk/.test(graph.read(file))) continue;
    const lines = flow.linesOf(file);
    const text = lines.join('\n');
    for (const m of text.matchAll(/\.(?:add_?ingress_?rule\(\s*(?:[\w.]*\bPeer\.any_?ipv[46]\(\)|[\w.]*\bPeer\.ipv[46]\(\s*["'](?:0\.0\.0\.0\/0|::\/0)["']\s*\))\s*,\s*|allow_?from_?any_?ipv4\(\s*)[\w.]*\bPort\.(\w+)(?:\(([^()]*)\))?/gi)) {
      const [a, b] = (m[2] ?? '').split(',').map((x) => x.trim());
      const ranges = /^all/i.test(m[1]!) ? [EVERY] : /^ssh$/i.test(m[1]!) ? [{ from: 22, to: 22 }] : /^rdp$/i.test(m[1]!) ? [{ from: 3389, to: 3389 }] : /^tcp/i.test(m[1]!) ? [range(b && /^\d+$/.test(b) ? `${a}-${b}` : (a ?? ''))] : /^(?:POSTGRES|MYSQL_AURORA|REDIS|MSSQL|ORACLE)$/.test(m[1]!) ? [range({ POSTGRES: '5432', MYSQL_AURORA: '3306', REDIS: '6379', MSSQL: '1433', ORACLE: '1521' }[m[1]!]!)] : [];
      const good = ranges.filter((x) => x !== undefined);
      if (good.length) out.push({ file, line: text.slice(0, m.index).split('\n').length, ranges: good, note: '' });
    }
  }

  // aws, az and gcloud
  for (const c of runs(graph)) {
    if (isPractice(c.file)) continue;
    const put = (ranges: Array<Range | undefined>) => {
      const good = ranges.filter((x) => x !== undefined);
      if (good.length) out.push({ file: c.file, line: c.line, ranges: good, note: '' });
    };
    if (/\baws\s+ec2\s+authorize-security-group-ingress\b/.test(c.text)) {
      if (flag(c.text, '--cidr') !== undefined ? open([flag(c.text, '--cidr')!]) : /CidrIp(?:v6)?["']?\s*[=:]\s*["']?(?:0\.0\.0\.0\/0|::\/0)/.test(c.text)) {
        const from = /FromPort["']?\s*[=:]\s*["']?(\d+)/.exec(c.text)?.[1];
        put([/^(?:-1|all)$/.test(flag(c.text, '--protocol') ?? '') ? EVERY : from ? range(`${from}-${/ToPort["']?\s*[=:]\s*["']?(\d+)/.exec(c.text)?.[1] ?? from}`) : range(flag(c.text, '--port') ?? '')]);
      }
    } else if (/\baz\s+network\s+nsg\s+rule\s+create\b/.test(c.text)) {
      // Azure fills in "from anywhere", "allow" and "inbound" when they are left out.
      const source = flag(c.text, '--source-address-prefixes') ?? flag(c.text, '--source-address-prefix') ?? '*';
      if (open([source]) && !/^deny$/i.test(flag(c.text, '--access') ?? '') && !/^outbound$/i.test(flag(c.text, '--direction') ?? '')) put((flag(c.text, '--destination-port-ranges') ?? flag(c.text, '--destination-port-range') ?? '').split(/[\s,]+/).map(range));
    } else if (/\baz\s+vm\s+open-port\b/.test(c.text)) put((flag(c.text, '--port') ?? '').split(',').map(range));
    else if (/\bgcloud\s+(?:\w+\s+)?compute\s+firewall-rules\s+create\b/.test(c.text)) {
      const source = flag(c.text, '--source-ranges');
      if (/^egress$/i.test(flag(c.text, '--direction') ?? '') || (source === undefined ? /--source-(?:tags|service-accounts)\b/.test(c.text) : !open(source.split(',')))) continue;
      const allow = flag(c.text, '--allow') ?? flag(c.text, '--rules') ?? '';
      put(allow.split(',').map((a) => (NOT_TCP.test(a.split(':')[0]!) ? undefined : a.includes(':') ? range(a.split(':')[1]!) : /^(?:all|tcp)$/i.test(a) ? EVERY : undefined)));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Managed databases
// ---------------------------------------------------------------------------

const PUBLIC_DB = /^(?:aws)?(?:rds)?(?:dbinstance|rdsclusterinstance|databaseinstance|databasecluster|clusterinstance|instance)$|^awsredshiftcluster$|^(?:aws)?dmsreplicationinstance$/;
const EVERYONE = { start: /^(?:0\.0\.0\.0|0\.0\.0\.1|1\.0\.0\.0|1\.1\.1\.1)$/, end: /^255\.255\.255\.25[45]$/ };

function databases(rule: Rule, graph: ProjectGraph, portOpen: boolean): Finding[] {
  const out: Finding[] = [];
  const everyone = (file: string, line: number, note = '') =>
    out.push(finding(rule, file, line, `The database accepts connections from every address on the internet${note}. Only its password is left between strangers and the data.`, 'Allow only the addresses that need it, or use a private network. To connect from your own computer, use the provider’s login proxy or a tunnel.'));
  const reachable = (file: string, line: number, note = '') =>
    out.push(finding(rule, file, line, `The database gets a public address${note}${portOpen ? ', and a firewall rule in this project opens its port to everyone' : ', so one wide firewall rule is enough to expose it'}.`, 'Switch the public address off and let the app reach the database inside the private network. To connect from your own computer, use a tunnel through Session Manager or a bastion.', portOpen ? 'high' : 'medium'));

  for (const r of resources(graph)) {
    if (r.data || isPractice(r.file)) continue;
    const value = (key: string, n: Node = r.body) => known(graph, r, get(n, key));
    if (PUBLIC_DB.test(r.id) && (r.from !== 'code' || /rds|redshift|dms/i.test(r.kind))) {
      const v = value('publicly_accessible');
      if (isTrue(v)) reachable(r.file, v!.line, origin(r, v));
      // CDK gives a database in a public subnet a public address unless told otherwise.
      const subnet = r.from === 'code' ? get(r.body, 'vpc_subnets') : undefined;
      if (subnet && !get(r.body, 'publicly_accessible') && /SubnetType\.PUBLIC\b/.test(subnet.text ?? str(subnet, 'subnetType'))) reachable(r.file, subnet.line);
    }
    if (/firewallrules?$/.test(r.id) && /sql|postgres|mysql|mariadb|redis|cosmos|synapse/.test(r.id)) {
      const start = value('start_ip_address') ?? value('start_ip');
      const end = value('end_ip_address') ?? value('end_ip');
      if (EVERYONE.start.test(start?.text ?? '') && EVERYONE.end.test(end?.text ?? '')) everyone(r.file, start!.line, origin(r, start));
      else if (start?.text === '0.0.0.0' && end?.text === '0.0.0.0')
        out.push(finding(rule, r.file, start.line, 'This rule does not mean “nobody”: it lets every customer of Azure reach the database, not only your own apps.', 'If you can, connect the app through a private network and remove the rule. If you keep it, make sure the database password is long and random.', 'low'));
    }
    if (/^(?:google|gcp)sqldatabaseinstance$/.test(r.id)) {
      const nets = [...items(r.body, 'settings.ip_configuration.authorized_networks')];
      const wide = nets.filter((n) => /^(?:0\.0\.0\.0\/[01]|128\.0\.0\.0\/1)$/.test(value('value', n)?.text ?? ''));
      if (open(wide.map((n) => value('value', n)!.text!))) everyone(r.file, get(wide[0], 'value')!.line);
    }
    if (/^mongodbatlasprojectip(?:accesslist|whitelist)$/.test(r.id)) {
      const v = value('cidr_block') ?? value('ip_address');
      if (v && open([v.text ?? ''])) out.push(finding(rule, r.file, v.line, 'The database accepts connections from every address on the internet. Only its password is left between strangers and the data.', 'List the addresses of your servers. If the host has no fixed addresses, use a private connection, or at least a long random password and a user with few rights.', 'medium'));
    }
  }

  for (const c of runs(graph)) {
    if (isPractice(c.file)) continue;
    if (/\baws\s+rds\s+(?:create|modify)-db-\w+/.test(c.text) && /\s--publicly-accessible\b/.test(c.text)) reachable(c.file, c.line);
    else if (/\baz\s+[\w-]+(?:\s+[\w-]+)*\s+firewall-rule\s+create\b/.test(c.text) && EVERYONE.start.test(flag(c.text, '--start-ip-address') ?? '') && EVERYONE.end.test(flag(c.text, '--end-ip-address') ?? '')) everyone(c.file, c.line);
    else if (/\baz\s+(?:postgres|mysql)\s+flexible-server\b/.test(c.text) && /^(?:0\.0\.0\.0-255\.255\.255\.255|all)$/i.test(flag(c.text, '--public-access') ?? '')) everyone(c.file, c.line);
    else if (/\bgcloud\s+(?:\w+\s+)?sql\s+instances\s+(?:create|patch)\b/.test(c.text) && open((flag(c.text, '--authorized-networks') ?? '').split(','))) everyone(c.file, c.line);
  }

  const flow = flowOf(graph);
  for (const [file, rec] of graph.files) {
    if (!['ts', 'js', 'py'].includes(rec.lang) || isPractice(file)) continue;
    const text = graph.read(file);
    if (!/\bPubliclyAccessible\b/.test(text)) continue;
    flow.linesOf(file).forEach((l, i) => {
      if (/\bPubliclyAccessible["']?\s*[:=]\s*(?:true|True)\b/.test(l)) reachable(file, i + 1);
    });
  }

  // Render: a list of allowed addresses that holds everyone
  for (const file of graph.files.keys()) {
    if (!/(^|\/)render\.ya?ml$/.test(file)) continue;
    for (const doc of readYaml(graph.read(file))) {
      const stores = [...items(doc, 'databases'), ...items(doc, 'services').filter((s) => /^(?:redis|keyvalue)$/.test(str(s, 'type')))];
      for (const s of stores) {
        const source = items(s, 'ipAllowList').find((n) => open([str(n, 'source')]));
        if (source) everyone(file, source.line);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Containers
// ---------------------------------------------------------------------------

const STORE = /(?:^|\/)(postgres|postgis|timescaledb(?:-ha)?|pgvector|mysql|mysql-server|mariadb|percona|mongo|mongodb|mongodb-community-server|redis|redis-stack(?:-server)?|valkey|keydb|dragonfly|elasticsearch|opensearch|memcached|clickhouse(?:-server)?|couchdb|cassandra|scylla|mssql\/server|sql-?server|etcd)$/;
const STOCK = /^(?:postgres|postgresql|password\d*|passw0rd|p@ssw0rd|root|admin|administrator|secret|change_?me|changeit|example|test|testing|mysql|mariadb|mongo|mongodb|redis|guest|pass|db|user|app|default|1234\d*|qwerty|toor)$/i;
/** `postgres`, and `\${DB_PASSWORD:-postgres}`. */
const stock = (value: string | undefined): boolean => value !== undefined && STOCK.test(/^\$\{\w+:?-([^}]*)\}$/.exec(value)?.[1] ?? value);

/** Why strangers can walk in, or undefined when there is a password or nobody can tell. */
function unlocked(s: Service): string | undefined {
  const env = (name: string) => s.env.get(name)?.value;
  const given = [str(s.body, 'command'), ...items(s.body, 'command').map((n) => n.text ?? ''), str(s.body, 'entrypoint')].join(' ');
  const weak = [...s.env].find(([k, v]) => /PASS(?:WORD)?$/i.test(k) && stock(v.value));
  if (env('POSTGRES_HOST_AUTH_METHOD') === 'trust' || isTrue({ line: 0, text: env('MYSQL_ALLOW_EMPTY_PASSWORD') ?? env('MARIADB_ALLOW_EMPTY_ROOT_PASSWORD') ?? env('ALLOW_EMPTY_PASSWORD') ?? '' })) return 'It asks for no password at all.';
  if (weak) return `Its password is \`${weak[0]}\` from every tutorial, which is the first thing that bots try.`;
  if (isFalse({ line: 0, text: env('xpack.security.enabled') ?? '' }) || isTrue({ line: 0, text: env('plugins.security.disabled') ?? env('DISABLE_SECURITY_PLUGIN') ?? '' })) return 'Its login is switched off.';
  if (/(?:^|\/)(?:redis|redis-stack(?:-server)?|valkey|keydb|dragonfly)$/.test(s.image) && !/^bitnami/.test(s.image) && !/requirepass|aclfile|\.conf\b/.test(given) && !env('REDIS_ARGS') && !get(s.body, 'configs')) return 'It asks for no password at all.';
  if (/^mongo$/.test(s.image) && !env('MONGO_INITDB_ROOT_USERNAME') && !env('MONGO_INITDB_ROOT_PASSWORD_FILE') && !get(s.body, 'env_file') && !/--auth\b|--keyFile\b|\.conf\b/.test(given)) return 'It asks for no password at all.';
  if (/^memcached$/.test(s.image)) return 'It asks for no password at all.';
  return undefined;
}

const PROXY = /(?:^|\/)(?:caddy|nginx|traefik|cloudflared|haproxy|nginx-proxy|acme-companion|certbot|kong|envoy|swag|nginx-proxy-manager)$/;

function containers(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  const all = services(graph);
  const shipped = runs(graph).filter((c) => /\bdocker(?:-|\s+)compose\b.*\bup\b/.test(c.text) && (/\.github\/|deploy|release|provision|setup-server/i.test(c.file) || /\bssh\b/.test(c.text)));
  const fix = 'Remove the `ports` entry: other services in the same file reach it by its name. To connect from the server itself, write `127.0.0.1:` in front, for example `"127.0.0.1:5432:5432"`.';
  const noted = new Set<string>();
  for (const s of all) {
    if (isPractice(s.file) || /override|devcontainer/i.test(s.file) || items(s.body, 'profiles').some((p) => /dev|test|debug|tool|local/i.test(p.text ?? ''))) continue;
    const port = s.ports.find((p) => !isLoopback(p.address));
    const insecure = s.ports.length ? adminWithoutLogin(s) : undefined;
    if (!port || (!STORE.test(s.image) && !insecure)) continue;
    const beside = all.filter((x) => x.file === s.file);
    const live =
      /prod|deploy|server|live/i.test(s.file) ||
      /^(?:always|unless-stopped)$/.test(str(s.body, 'restart')) ||
      beside.some((x) => PROXY.test(x.image) || x.ports.some((p) => /^(?:80|443)$/.test(p.host))) ||
      shipped.length > 0;
    const open = insecure ?? unlocked(s);
    if (!live) {
      if (!insecure && !noted.has(s.file)) {
        noted.add(s.file);
        out.push(finding(rule, s.file, port.line, `If this file ever runs on a server, \`${s.name}\` is open to the whole internet: Docker opens its ports past the server’s own firewall (ufw).${open ? ` ${open}` : ''}`, fix, 'low'));
      }
      continue;
    }
    out.push(finding(rule, s.file, port.line, `\`${s.name}\` is open to the whole internet on port ${port.host || port.container}. Docker opens it past the server’s own firewall (ufw), so only a firewall at the hosting company would stop anyone.${open ? ` ${open}` : ''}`, fix, open ? 'critical' : 'high'));
  }

  for (const c of runs(graph)) {
    if (!/\bdocker\s+run\b/.test(c.text) || isPractice(c.file) || !/deploy|prod|server|provision|release|install|user.?data|bootstrap/i.test(c.file)) continue;
    const words = c.text.split(/\s+/);
    const image = words.find((w, i) => i > 1 && STORE.test(w.replace(/@.*$/, '').replace(/:[^/:]*$/, '')) && !/^-/.test(w));
    const published = [...c.text.matchAll(/(?:\s-p|\s--publish)[\s=]+["']?((?:[\d.]+:)?\d+:\d+)/g)].map((m) => m[1]!).find((p) => p.split(':').length < 3 || !isLoopback(p.split(':')[0]!));
    if (image && published) out.push(finding(rule, c.file, c.line, `This starts ${image.replace(/:.*$/, '')} with its port open to the whole internet. Docker opens it past the server’s own firewall (ufw).`, 'Write `127.0.0.1:` in front of the port, or leave `-p` out and put the app on the same Docker network.'));
  }

  for (const m of manifests(graph)) {
    if (m.kind !== 'Service' || isPractice(m.file) || str(m.body, 'spec.type') !== 'LoadBalancer' || get(m.body, 'spec.loadBalancerSourceRanges')) continue;
    const notes = [...(get(m.body, 'metadata.annotations')?.map ?? [])];
    if (notes.some(([k, v]) => /internal|scheme|load-balancer-type/i.test(k) && /^(?:true|internal|private|"?0\.0\.0\.0\/0"?)$/i.test(v.text ?? ''))) continue;
    const port = items(m.body, 'spec.ports').find((p) => PORTS.has(Number(str(p, 'targetPort') || str(p, 'port'))) || PORTS.has(Number(str(p, 'port'))));
    const at = port && (get(port, 'port') ?? port);
    if (at) out.push(finding(rule, m.file, get(m.body, 'spec.type')!.line, `The load balancer puts ${PORTS.get(Number(str(port, 'port'))) ?? PORTS.get(Number(str(port, 'targetPort')))} of \`${m.name}\` on the public internet.`, 'Use `type: ClusterIP`: other pods reach it by its name. To connect yourself, use `kubectl port-forward`.'));
  }

  for (const file of graph.files.keys()) {
    if (!/(^|\/)fly(?:\.[\w-]+)?\.toml$/.test(file) || isPractice(file)) continue;
    const lines = graph.read(file).split('\n');
    const at = lines.findIndex((l) => PORTS.has(Number(/^\s*internal_port\s*=\s*(\d+)/.exec(l)?.[1])));
    if (at >= 0 && lines.slice(at).some((l) => /^\s*(?:\[\[services\.ports\]\]|port\s*=)/.test(l))) out.push(finding(rule, file, at + 1, `This puts ${PORTS.get(Number(/(\d+)/.exec(lines[at]!)![1]))} on the public internet.`, 'Remove the `[[services]]` part. Other apps in your Fly organisation reach it through the private `.internal` address.'));
  }
  return out;
}

/** Tools that show or change everything, started with their login switched off. */
function adminWithoutLogin(s: Service): string | undefined {
  const given = items(s.body, 'command').map((n) => n.text ?? '').join(' ');
  const env = (name: string) => s.env.get(name)?.value ?? '';
  if (/(?:^|\/)traefik$/.test(s.image) && /--api\.insecure(?:=true)?(?=\s|$)/.test(given) && s.ports.some((p) => p.container === 8080 && !isLoopback(p.address))) return 'Its control page has the login switched off.';
  if (/(?:^|\/)grafana(?:-oss|-enterprise)?$/.test(s.image) && /^true$/i.test(env('GF_AUTH_ANONYMOUS_ENABLED')) && /^(?:admin|editor)$/i.test(env('GF_AUTH_ANONYMOUS_ORG_ROLE'))) return 'Everyone who opens it is an administrator.';
  if (/(?:^|\/)mongo-express$/.test(s.image) && /^false$/i.test(env('ME_CONFIG_BASICAUTH') || env('ME_CONFIG_BASICAUTH_ENABLED'))) return 'Its login is switched off.';
  if (/jupyter\//.test(s.image) && /--(?:NotebookApp|ServerApp|IdentityProvider)\.token=(?:''|""|(?=\s|$))/.test(given)) return 'Its login is switched off, and it runs any code it is given.';
  return undefined;
}

export const openPort: Rule = {
  id: 'open-port',
  family: 'security',
  severity: 'high',
  title: 'Database or server login open to the whole internet',
  description: 'Bots scan every address on the internet all the time. A database, cache or server login that answers to everyone is found within minutes, and a weak or leaked password is then enough to copy or wipe the data.',
  run({ graph }) {
    const out: Finding[] = [];
    const rules = firewallRules(graph);
    for (const o of rules) {
      const ports = inside(o.ranges);
      if (!ports.length || out.some((f) => f.file === o.file && f.line === o.line)) continue;
      const every = o.ranges.some(whole);
      const onlyLogin = !every && ports.every((p) => p === 22);
      const what = every ? 'Every port' : ports.length > 3 ? `${ports.slice(0, 3).map((p) => PORTS.get(p)).join(', ')} and more` : ports.map((p) => PORTS.get(p)).join(' and ');
      const severity: Severity = onlyLogin ? 'medium' : 'high';
      out.push(
        finding(
          this,
          o.file,
          o.line,
          `${what[0]!.toUpperCase()}${what.slice(1)} ${every || ports.length === 1 ? 'is' : 'are'} open to the whole internet here${o.note}.`,
          onlyLogin ? 'Allow only your own address, or use the provider’s login service (Session Manager, Azure Bastion, Identity-Aware Proxy) and close the port. At the least, allow keys only and no passwords.' : 'Let only the app reach it: name the app’s security group, network tag or private address range as the source. Leave only ports 80 and 443 open to everyone.',
          severity,
        ),
      );
    }
    const databasePort = rules.some((o) => inside(o.ranges).some((p) => p !== 22 && p !== 3389));
    out.push(...databases(this, graph, databasePort), ...containers(this, graph));
    return out;
  },
};

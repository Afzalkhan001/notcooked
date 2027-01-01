// Cloud keys in connection strings, links, state files, Kubernetes files and server descriptions.
// Every secret is made here at run time, so that this file holds none.
import { createHash } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { cleanupProjects, FAKE_AWS_KEY, FAKE_DB_URL, makeProject, workDone } from '../test-helpers.js';
import type { Finding } from '../types.js';
import { cloudSecrets } from './cloudsecrets.js';
import { hardcodedSecret, scanTextForSecrets } from './secrets.js';

afterAll(cleanupProjects);

const scan = async (files: Record<string, string>): Promise<Finding[]> => {
  const root = makeProject(files);
  await indexProject(root);
  return cloudSecrets(hardcodedSecret, ProjectGraph.load(root));
};
const at = async (files: Record<string, string>) => (await scan(files)).map((f) => `${f.file}:${f.line} ${f.severity}`).sort();
const quiet = async (files: Record<string, string>) => expect([files, await at(files)]).toEqual([files, []]);

/** Random bytes that are the same in every run. */
const bytes = (n: number, seed = 'a') => createHash('sha512').update(seed).digest().subarray(0, n);
const KEY = bytes(64).toString('base64');
const BUS = bytes(32).toString('base64');
const SIG = encodeURIComponent(bytes(32, 'sig').toString('base64'));
const PW = ['Xk9v', 'Q2mL', 'pR7t'].join('!');
const TOKEN = bytes(24, 'token').toString('hex');
/** What people make up when they need a key. */
const PHRASE = ['Copper', 'Window', 'Maple', '4821'].join('-');
const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64');

const account = (key: string) => `DefaultEndpointsProtocol=https;AccountName=shop;${'Account' + 'Key'}=${key};EndpointSuffix=core.windows.net`;
const bus = (key: string, host = 'sb://shop.servicebus.windows.net/') => `Endpoint=${host};SharedAccessKeyName=Root;${'SharedAccess' + 'Key'}=${key}`;
const link = (rest: string) => `https://shop.blob.core.windows.net/files?sv=2024-11-04&${rest}&sig=${SIG}`;

describe('Azure keys and links', () => {
  it('finds the key of a storage account in every kind of file', async () => {
    expect(
      await at({
        'src/a.ts': `// ${account(KEY)}\nexport const c = '${account(KEY)}';\n`,
        'lib/b.py': `from x import y\nc = y(account_key="${KEY}")\n`,
        'src/c.js': `const c = new StorageSharedKeyCredential('shop', '${KEY}');\n`,
        'appsettings.json': `{\n  "ConnectionStrings": {\n    "Files": "${account(KEY)}"\n  }\n}\n`,
        'Api/Files.cs': `class A {\n  const string C = "${account(KEY)}";\n}\n`,
        'web.config': `<configuration>\n  <!-- ${account(KEY)} -->\n  <add connectionString="${account(KEY)}" />\n</configuration>\n`,
        '.env': `AZURE_STORAGE_CONNECTION_STRING=${account(KEY)}\n`,
      }),
    ).toEqual(['.env:1 critical', 'Api/Files.cs:2 critical', 'appsettings.json:3 critical', 'lib/b.py:2 critical', 'src/a.ts:2 critical', 'src/c.js:1 critical', 'web.config:3 critical']);
  });

  it('leaves out stand-ins, emulators, practice files and ignored files', async () => {
    const emulator = 'Eby8vdM02x' + KEY.slice(10);
    await quiet({
      '.gitignore': '.env\n',
      '.env': `C=${account(KEY)}\n`,
      '.env.example': `C=${account(KEY)}\n`,
      'tests/a.test.ts': `const c = '${account(KEY)}';\n`,
      'src/a.ts': `const a = '${account(emulator)}';\nconst b = 'UseDevelopmentStorage=true';\nconst c = \`${account('${process.env.KEY}')}\`;\nconst d = '${account('<your-key>')}';\nconst publicKey = '${KEY}';\n`,
      'src/b.ts': `const x = '${'C2y6yDjf5/' + KEY.slice(10)}';\nconst key = '${'A'.repeat(86)}==';\n`,
      'src/insights.ts': "export const s = 'InstrumentationKey=3f2b1c4d-1111-4222-8333-abcdefabcdef;IngestionEndpoint=https://x.in.applicationinsights.azure.com/';\n",
    });
  });

  it('finds the key of a message service and of a database', async () => {
    expect(await at({ 'src/q.ts': `const c = "${bus(BUS)}";\nconst d = "${bus(BUS, 'sb://localhost')};UseDevelopmentEmulator=true";\nconst e = "${bus('SAS_KEY_VALUE')}";\n` })).toEqual(['src/q.ts:1 critical']);
    const sql = (host: string, pw: string) => `Server=tcp:${host},1433;Database=shop;User ID=app;${'Pass' + 'word'}=${pw};Encrypt=True`;
    expect(await at({ 'Api/Db.cs': `var a = "${sql('shop.database.windows.net', PW)}";\nvar b = "${sql('localhost', PW)}";\nvar c = "${sql('db', PW)}";\nvar d = "${sql('shop.database.windows.net', '{your_password}')}";\nvar e = $"${sql('shop.database.windows.net', '{pw}')}";\n` })).toEqual(['Api/Db.cs:1 critical']);
    expect(await at({ 'src/r.ts': `const r = 'shop.redis.cache.windows.net:6380,${'pass' + 'word'}=${BUS},ssl=True';\n` })).toEqual(['src/r.ts:1 critical']);
  });

  it('finds the password of a database in every order, and not in code that passes one on', async () => {
    const word = 'pass' + 'word';
    const plain = PW.replace(/!/g, '');
    expect(
      await at({
        'src/first.ts': `const c = 'User ID=app;${word}=${plain};Server=tcp:shop.database.windows.net,1433';\n`,
        'app.properties': `url=jdbc:sqlserver://shop.database.windows.net:1433;database=shop;${word}=${plain};encrypt=true\n`,
        'jobs/sync.py': `c = connect("host=db.acme-shop.com user=app ${word}=${plain}")\n`,
      }),
    ).toEqual(['app.properties:1 critical', 'jobs/sync.py:1 critical', 'src/first.ts:1 critical']);
    await quiet({
      'api/db.py': 'c = pymysql.connect(host=settings.DB_HOST, password=settings.DB_PASSWORD, database="x")\n',
      'public/app.js': 'var a="x";this.host=t.host;host=e.hostname;password=e.userPassword1;b="y";\n',
      'Api/Mail.cs': 'server = cfg.Server; pwd = cfg.Pwd1;\n',
    });
  });

  it('names a key of Azure only where Azure is used', async () => {
    expect(await at({ 'api/db.py': `c = CosmosClient("https://shop.documents.azure.com:443/", credential="${KEY}")\n` })).toEqual(['api/db.py:1 critical']);
    await quiet({ 'config/session.yaml': `cookieKey: ${KEY}\nstore: redis storage\n` });
  });

  it('reads what a link allows and until when', async () => {
    expect(await at({ 'src/a.ts': `const a = '${link('se=2099-01-01&sr=c&sp=rwdl')}';\nconst b = '${link('se=2099-01-01&sr=c&sp=rl')}';\n`, 'docs/a.html': `<a href="${link('se=2099-01-01T00%3A00%3A00Z&sr=c&sp=racwdl').replace(/&/g, '&amp;')}">x</a>\n` })).toEqual(['docs/a.html:1 critical', 'src/a.ts:1 critical', 'src/a.ts:2 medium']);
    await quiet({ 'src/a.ts': `const old = '${link('se=2021-01-01&sr=c&sp=rwdl')}';\nconst one = '${link('se=2099-01-01&sr=b&sp=r')}';\nconst cut = '${link('se=2099-01-01&sr=c&sp=rwdl').replace(SIG, 'REDACTED')}';\n` });
  });

  it('finds the machine keys of a website', async () => {
    const keys = (v: string) => `<system.web>\n  <machineKey validation="SHA1"\n    ${'validation' + 'Key'}="${v}" />\n</system.web>\n`;
    expect(await at({ 'Web.config': keys(bytes(64).toString('hex').toUpperCase()) })).toEqual(['Web.config:2 critical']);
    await quiet({ 'Web.config': keys('AutoGenerate,IsolateApps') });
    await quiet({ 'Web.config': `<!-- ${keys(bytes(64).toString('hex'))} -->\n` });
  });
});

describe('files that hold secrets by nature', () => {
  const state = (resources: unknown[]) => JSON.stringify({ version: 4, terraform_version: '1.9.0', lineage: 'x', outputs: {}, resources }, null, 1);
  it('finds the state of Terraform, and what is in it', async () => {
    const files = { 'infra/terraform.tfstate': state([{ type: 'aws_db_instance', instances: [{ attributes: { id: 'db', password: PW } }] }]), 'b/terraform.tfstate.backup': state([{ type: 'aws_s3_bucket', instances: [{ attributes: { id: 'b' } }] }]) };
    const line = files['infra/terraform.tfstate'].split('\n').findIndex((l) => l.includes(PW)) + 1;
    expect(await at(files)).toEqual(['b/terraform.tfstate.backup:1 medium', `infra/terraform.tfstate:${line} critical`]);
    await quiet({ 'terraform.tfstate': state([]), '.terraform.lock.hcl': 'provider "x" {\n  hashes = ["h1:abc"]\n}\n', 'test/fixtures/terraform.tfstate': files['infra/terraform.tfstate'] });
  });

  it('finds a kubeconfig file with a key in it', async () => {
    const config = (server: string, user: string) => `apiVersion: v1\nkind: Config\nclusters:\n- name: main\n  cluster:\n    server: ${server}\nusers:\n- name: admin\n  user:\n    ${user}\n`;
    const cert = `client-key-data: ${b64(bytes(64))}`;
    expect(await at({ 'deploy/kubeconfig': config('https://203.0.113.9:6443', cert), 'k.yaml': config('https://k.shop.io', `token: ${TOKEN}`) })).toEqual(['deploy/kubeconfig:10 critical', 'k.yaml:10 critical']);
    await quiet({ 'a.yaml': config('https://127.0.0.1:6443', cert), 'b.yaml': config('https://k.shop.io', 'exec:\n      command: aws'), 'c.yaml': config('https://k.shop.io', 'token: ${TOKEN}') });
  });
});

describe('Kubernetes Secrets', () => {
  const secret = (body: string, kind = 'Secret') => `apiVersion: v1\nkind: ${kind}\nmetadata:\n  name: app\n${body}`;
  it('finds values in base64 and in plain text, once for each Secret', async () => {
    const [f, ...more] = await scan({ 'k8s/a.yaml': secret(`data:\n  username: ${b64('app')}\n  password: ${b64(PW)}\n  API_TOKEN: ${b64(bytes(32))}\n`) });
    expect([f!.line, f!.severity, more]).toEqual([7, 'high', []]);
    expect(f!.message).toContain('`password`, `API_TOKEN`');
    expect(JSON.stringify(f)).not.toContain(PW);
    expect(await at({ 'k8s/b.yaml': secret(`stringData:\n  DB_PASSWORD: ${PW}\n`) })).toEqual(['k8s/b.yaml:6 high']);
    expect(await at({ 'k8s/c.yaml': secret(`data:\n  aws: ${b64(`key=${FAKE_AWS_KEY}`)}\n`) })).toEqual(['k8s/c.yaml:6 high']);
    expect(await at({ 'k8s/d.yaml': secret(`type: kubernetes.io/dockerconfigjson\ndata:\n  .dockerconfigjson: ${b64(JSON.stringify({ auths: { 'ghcr.io': { auth: b64(`me:${TOKEN}`) } } }))}\n`) })).toEqual(['k8s/d.yaml:7 critical']);
  });

  it('finds a whole settings file in one value, and a password in a ConfigMap', async () => {
    expect(await at({ 'k8s/a.yaml': secret(`data:\n  .env: ${b64(`DB_HOST=db\nDB_PASSWORD=${PW}\n`)}\n`), 'k8s/b.yaml': secret(`stringData:\n  app.yaml: |\n    db:\n      password: ${PW}\n`), 'k8s/c.yaml': secret(`data:\n  DB_HOST: db\n  DB_PASSWORD: ${PW}\n`, 'ConfigMap') })).toEqual(['k8s/a.yaml:6 high', 'k8s/b.yaml:6 high', 'k8s/c.yaml:7 high']);
  });

  it('leaves out encrypted files, templates, stand-ins and public halves', async () => {
    // The name of this file is also the name of a hosting file.
    await quiet({ 'k8s/secrets.yaml': secret(`data:\n  password: ${b64('changeme')}\n`) });
    await quiet({ 'k8s/secrets.yaml': secret(`spec:\n  encryptedData:\n    password: ${b64(bytes(64))}\n`, 'SealedSecret') });
    await quiet({
      'k8s/a.yaml': secret(`spec:\n  encryptedData:\n    password: ${b64(bytes(64))}\n`, 'SealedSecret'),
      'k8s/b.yaml': secret(`stringData:\n  password: ENC[AES256_GCM,data:abc,type:str]\nsops:\n  version: 3.9.0\n`),
      'k8s/c.yaml': secret(`stringData:\n  password: \${DB_PASSWORD}\n  token: <token>\n`),
      'k8s/d.yaml': secret(`data:\n  password: ${b64('changeme')}\n  username: ${b64('app-user')}\n  host: ${b64('db.shop.svc:5432')}\n`),
      'k8s/e.yaml': secret(`type: kubernetes.io/tls\ndata:\n  ca.crt: ${b64('-----BEGIN CERTIFICATE-----\nabc')}\n`),
      // hardcoded-secret finds this one itself, on the line of the address.
      'k8s/g.yaml': secret(`stringData:\n  app.json: |\n    {"db": "${FAKE_DB_URL}"}\n`),
      'chart/templates/f.yaml': secret('data:\n  password: {{ .Values.password | b64enc }}\n'),
    });
  });

  it('finds a password in the settings of a container', async () => {
    const pod = (env: string) => `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: app\nspec:\n  template:\n    spec:\n      containers:\n        - name: app\n          env:\n            - name: DB_PASSWORD\n              ${env}\n`;
    expect(await at({ 'k8s/app.yaml': pod(`value: ${PW}`) })).toEqual(['k8s/app.yaml:12 high']);
    await quiet({ 'k8s/app.yaml': pod('valueFrom: { secretKeyRef: { name: app, key: password } }') });
  });
});

describe('passwords in files that describe servers', () => {
  it('finds them in every format', async () => {
    const cases: Array<[string, string, number]> = [
      ['main.tf', `resource "aws_db_instance" "a" {\n  username = "app"\n  password = "${PW}"\n}\n`, 3],
      ['vars.tf', `variable "db_password" {\n  type    = string\n  default = "${PW}"\n}\n`, 3],
      ['via.tf', `locals {\n  db = "${PW}"\n}\nresource "aws_db_instance" "a" {\n  password = local.db\n}\n`, 5],
      ['prod.tfvars', `region = "eu-west-1"\ndb_password = "${PW}"\n`, 2],
      ['version.tf', `resource "aws_secretsmanager_secret_version" "a" {\n  secret_string = "${PW}"\n}\n`, 2],
      ['main.bicep', `param location string\nparam adminPassword string = '${PW}'\n`, 2],
      ['sql.bicep', `resource s 'Microsoft.Sql/servers@2023-08-01' = {\n  name: 's'\n  properties: {\n    administratorLoginPassword: '${PW}'\n  }\n}\n`, 4],
      ['template.yaml', `Resources:\n  Db:\n    Type: AWS::RDS::DBInstance\n    Properties:\n      MasterUserPassword: ${PW}\n`, 5],
      ['render.yaml', `services:\n  - type: web\n    envVars:\n      - key: ADMIN_PASSWORD\n        value: ${PW}\n`, 5],
      ['wrangler.toml', `name = "x"\n[vars]\nADMIN_PASSWORD = "${PW}"\n`, 3],
      ['wrangler.jsonc', `{\n  // the worker\n  "vars": { "ADMIN_PASSWORD": "${PW}" },\n}\n`, 3],
      ['fly.toml', `app = "x"\n[env]\n  DB_PASS = "${PW}"\n`, 3],
      ['docker-compose.prod.yml', `services:\n  db:\n    image: postgres\n    environment:\n      - POSTGRES_PASSWORD=${PW}\n`, 5],
      ['main.bicepparam', `using './main.bicep'\nparam adminPassword = '${PW}'\n`, 2],
      ['module.bicep', `module db './db.bicep' = {\n  name: 'db'\n  params: {\n    adminPassword: '${PW}'\n  }\n}\n`, 4],
      ['azuredeploy.json', `{ "$schema": "https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#",\n  "parameters": { "adminPassword": { "type": "securestring",\n    "defaultValue": "${PW}" } } }\n`, 3],
      ['stack.yml', `Parameters:\n  DbPassword:\n    Type: String\n    Default: ${PW}\nResources:\n  B:\n    Type: AWS::S3::Bucket\n`, 4],
      ['Pulumi.prod.yaml', `config:\n  app:dbPassword: ${PW}\n`, 2],
      ['kustomization.yaml', `secretGenerator:\n  - name: app\n    literals:\n      - DB_PASSWORD=${PW}\n`, 4],
      ['web.config', `<appSettings>\n  <add key="SmtpPassword" value="${PW}" />\n</appSettings>\n`, 2],
      ['ssm.tf', `resource "aws_ssm_parameter" "db" {\n  name  = "/prod/db_password"\n  value = "${PW}"\n}\n`, 3],
      ['task-definition.json', `{ "containerDefinitions": [\n  { "environment": [\n    { "name": "DB_PASSWORD", "value": "${PW}" }\n  ] }\n] }\n`, 3],
      ['prod.auto.tfvars.json', `{\n  "db_password": "${PW}"\n}\n`, 2],
      ['live/db/terragrunt.hcl', `inputs = {\n  db_password = "${PW}"\n}\n`, 2],
      ['params.json', `[\n  { "ParameterKey": "DbPassword", "ParameterValue": "${PW}" }\n]\n`, 2],
      ['samconfig.toml', `[default.deploy.parameters]\nparameter_overrides = "Stage=\\"prod\\" DbPassword=\\"${PW}\\""\n`, 2],
      ['chart/values-prod.yaml', `postgresql:\n  auth:\n    password: ${PW}\n`, 3],
      ['ops/group_vars/all.yml', `db_password: ${PW}\n`, 1],
      ['setup.sh', `set -e\naz sql server create --admin-user app --admin-password '${PW}'\n`, 2],
      ['k8s.sh', `kubectl create secret generic db --from-literal=user=app --from-literal=password=${PW}\n`, 1],
      ['rds.sh', `aws rds create-db-instance --db-instance-identifier x \\\n  --master-user-password ${PW}\n`, 1],
      ['apps.ps1', `az containerapp create --name api --secrets "db-password=${PW}"\n`, 1],
    ];
    for (const [file, text, line] of cases) expect([file, await at({ [file]: text })]).toEqual([file, [`${file}:${line} high`]]);
  });

  it('names the settings once for each file and never prints a value', async () => {
    const all = await scan({ 'render.yaml': `services:\n  - envVars:\n      - key: ADMIN_PASSWORD\n        value: ${PW}\n      - key: SESSION_SECRET\n        value: ${TOKEN}\n` });
    expect(all.map((f) => f.line)).toEqual([4]);
    expect(all[0]!.message).toContain('`ADMIN_PASSWORD`, `SESSION_SECRET` are written here');
    expect(JSON.stringify(all)).not.toMatch(new RegExp(`${PW}|${TOKEN}`));
  });

  it('leaves out references, stand-ins, public values and passwords that are made later', async () => {
    await quiet({
      'main.tf': `resource "aws_db_instance" "a" {\n  password = var.db_password\n  manage_master_user_password = true\n}\nresource "aws_db_instance" "b" {\n  password = random_password.db.result\n}\nresource "aws_db_instance" "c" {\n  password = "${PW}"\n  lifecycle {\n    ignore_changes = [password]\n  }\n}\nvariable "db_password" {\n  sensitive = true\n}\nresource "x" "y" {\n  password = "\${var.a}-x1"\n  # password = "${PW}"\n  secret_name = "prod/db-password"\n  client_secret = "app-client-secret"\n}\n`,
      'names.tf': 'resource "x" "y" {\n  bypass = "AzureServices1"\n  compass = "north-west-9"\n}\n',
      'Pulumi.prod.yaml': `config:\n  app:dbPassword:\n    secure: AAAB${KEY}\n`,
      'README.md': `Server=tcp:myserver.database.windows.net,1433;User ID=a;${'Pass' + 'word'}=${PW};\n`,
      'terraform.tfvars.example': `db_password = "${PW}"\n`,
      'main.bicep': "@secure()\nparam adminPassword string\nparam secretName string = 'db-password'\nresource a 'x@1' = {\n  properties: {\n    password: kv.getSecret('a1b2c3')\n    conn: '@Microsoft.KeyVault(SecretUri=https://v.vault.azure.net/secrets/a1)'\n  }\n}\n",
      'template.yaml': "Parameters:\n  DbPassword:\n    Type: String\n    NoEcho: true\nResources:\n  Db:\n    Type: AWS::RDS::DBInstance\n    Properties:\n      MasterUserPassword: !Ref DbPassword\n  B:\n    Type: AWS::RDS::DBInstance\n    Properties:\n      MasterUserPassword: '{{resolve:secretsmanager:db:SecretString:password}}'\n",
      'render.yaml': 'services:\n  - envVars:\n      - key: ADMIN_PASSWORD\n        generateValue: true\n      - key: API_TOKEN\n        sync: false\n',
      'wrangler.toml': `[vars]\nTURNSTILE_SITE_KEY = "1x00000000000000000000AA"\nFIREBASE_API_KEY = "abc${TOKEN}"\nPASSWORD_MIN = "12"\nADMIN_PASSWORD = "changeme1"\n`,
      'docker-compose.yml': `services:\n  db:\n    environment:\n      POSTGRES_PASSWORD: ${PW}\n`,
      'chart/values.yaml': `auth:\n  password: ${PW}\n`,
      'chart/values-prod.yaml': `tlsSecret: shop-acme-com-tls-2024\nexistingSecret: shop-db\nsealed:\n  DB_PASSWORD: AgBy3i4O${KEY}\n`,
      'apprunner.yaml': 'env:\n  - name: VITE_STREAM_API_KEY\n    value: k4h7s9d2m5x8q1w3\n',
      'setup.sh': 'az sql server create --admin-password "$ADMIN_PASSWORD"\nkubectl create secret generic db --from-literal=password="$(openssl rand -base64 32)"\naws rds create-db-instance --manage-master-user-password --allocated-storage 20\ngcloud sql users set-password app-user1 --password=YOUR_PASSWORD\naws ssm put-parameter --name /app/db-password --value "$PW"\n',
      'kind.sh': `kind create cluster\nkubectl create secret generic db --from-literal=password=${PW}\n`,
    });
  });
});

describe('keys that somebody made up', () => {
  it('finds them in the settings of a service', async () => {
    const cases: Array<[string, string, number]> = [
      ['app.bicep', `resource a 'Microsoft.App/containerApps@2024-03-01' = {\n  name: 'api'\n  properties: {\n    template: { containers: [ { env: [\n      { name: 'PORT', value: '8080' }\n      { name: 'LINK_SIGNING_KEY', value: '${PHRASE}' }\n    ] } ] }\n  }\n}\n`, 6],
      ['secrets.bicep', `resource a 'Microsoft.App/containerApps@2024-03-01' = {\n  name: 'api'\n  properties: {\n    configuration: {\n      secrets: [\n        { name: 'link-signing-key', value: '${PHRASE}' }\n      ]\n    }\n  }\n}\n`, 6],
      ['run.tf', `resource "google_cloud_run_v2_service" "a" {\n  template {\n    containers {\n      env {\n        name  = "SCANNER_KEY"\n        value = "${PHRASE}"\n      }\n    }\n  }\n}\n`, 6],
      ['azuredeploy.json', `{ "$schema": "https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#",\n  "resources": [ { "type": "Microsoft.Web/sites", "name": "x", "properties": { "siteConfig": { "appSettings": [\n    { "name": "WEBHOOK_TOKEN", "value": "${PHRASE}" } ] } } } ] }\n`, 3],
      ['fly.toml', `app = "x"\n[env]\n  PRINTER_KEY = "${PHRASE}"\n`, 3],
    ];
    for (const [file, text, line] of cases) expect([file, await at({ [file]: text })]).toEqual([file, [`${file}:${line} high`]]);
  });

  it('leaves out names, versions and keys that open nothing', async () => {
    await quiet({
      'fly.toml': `app = "x"\n[env]\n  CACHE_KEY = "${PHRASE}"\n  SORT_KEY = "${PHRASE}"\n  VITE_MAP_KEY = "${PHRASE}"\n  ROOM = "${PHRASE}"\n  SIGNING_KEY = "Shop-Prod-Signing-001"\n  LINK_KEY = "Spring-Garden-2024"\n  DOOR_KEY = "copper-window-maple-4821"\n`,
      'app.bicep': "resource a 'x@1' = {\n  properties: {\n    settings: [\n      { name: 'LINK_SIGNING_KEY', value: '@Microsoft.KeyVault(SecretUri=https://v.vault.azure.net/secrets/link)' }\n      { name: 'DOOR_KEY', value: doorKey }\n    ]\n  }\n}\n",
    });
  });

  it('reads the files that start programs on a server', async () => {
    const pm2 = (env: string, name = 'env') => `module.exports = {\n  apps: [\n    {\n      name: 'api',\n      script: 'server.js',\n      ${name}: {\n        PORT: 3000,\n        ${env},\n      },\n    },\n  ],\n};\n`;
    expect(await at({ 'ecosystem.config.js': pm2(`SCANNER_KEY: '${PHRASE}'`) })).toEqual(['ecosystem.config.js:8 high']);
    expect(await at({ 'deploy/pm2.config.cjs': pm2(`DB_PASS: '${PW}'`, 'env_production') })).toEqual(['deploy/pm2.config.cjs:8 high']);
    expect(await at({ 'ecosystem.json': `{ "apps": [ { "name": "api",\n  "env": { "SMTP_PASSWORD": "${PW}" } } ] }\n` })).toEqual(['ecosystem.json:2 high']);
    expect(await at({ 'sst.config.ts': `export default {\n  async run() {\n    new sst.aws.Function('Api', {\n      handler: 'src/api.handler',\n      environment: {\n        DB_PASS: '${PW}',\n      },\n    });\n  },\n};\n` })).toEqual(['sst.config.ts:6 high']);
    expect(await at({ 'infra/stack.py': `from aws_cdk import aws_lambda as lam\nlam.Function(self, "Api",\n    environment={\n        "DB_PASS": "${PW}",\n    },\n)\n` })).toEqual(['infra/stack.py:4 high']);
    await quiet({ 'ecosystem.config.js': pm2(`SCANNER_KEY: process.env.SCANNER_KEY, // '${PHRASE}'\n        PUBLIC_KEY: '${PHRASE}'`) });
    await quiet({ 'ecosystem.config.js': pm2(`DB_PASS: '${PW}'`, 'env_development') });
    await quiet({ 'ecosystem.config.js': pm2(`NODE_ENV: 'development', DB_PASS: '${PW}'`) });
    // Other code has its own rules.
    await quiet({ 'src/options.ts': `export const options = { env: { SCANNER_KEY: '${PHRASE}' } };\n` });
  });
});

describe('links that are made without a real end', () => {
  it('finds write rights for years', async () => {
    expect(
      await at({
        'src/a.ts': "const q = generateBlobSASQueryParameters({\n  containerName: 'x',\n  permissions: ContainerSASPermissions.parse('racwdl'),\n  expiresOn: new Date('2099-12-31'),\n}, cred);\n",
        'src/b.ts': "const expiresOn = new Date();\nexpiresOn.setFullYear(expiresOn.getFullYear() + 10);\nconst url = await client.generateSasUrl({ permissions: BlobSASPermissions.parse('rw'), expiresOn });\n",
        'src/c.ts': "const url = await client.generateSasUrl({\n  permissions: BlobSASPermissions.from({ write: true }),\n  expiresOn: new Date(Date.now() + 5 * 365 * 24 * 60 * 60 * 1000),\n});\n",
        'lib/d.py': "sas = generate_container_sas(\n    account_name='x',\n    permission=ContainerSasPermissions(read=True, write=True),\n    expiry=datetime.utcnow() + timedelta(days=3650),\n)\n",
        'src/f.ts': "const TEN_YEARS = 10 * 365 * 24 * 60 * 60 * 1000;\nconst expiresOn = new Date(Date.now() + TEN_YEARS);\nconst url = generateAccountSASQueryParameters({ expiresOn, permissions: AccountSASPermissions.parse('rwdl') }, cred);\n",
        'e.sh': 'az storage container generate-sas -n x --permissions acdlrw --expiry 2099-01-01 -o tsv\n',
      }),
    ).toEqual(['e.sh:1 high', 'lib/d.py:4 high', 'src/a.ts:4 high', 'src/b.ts:3 high', 'src/c.ts:3 high', 'src/f.ts:3 high']);
  });

  it('leaves out short ones and ones for reading', async () => {
    await quiet({
      'src/a.ts': "const a = generateBlobSASQueryParameters({ permissions: BlobSASPermissions.parse('r'), expiresOn: new Date('2099-12-31') }, c);\n",
      'src/b.ts': "const b = await x.generateSasUrl({ permissions: BlobSASPermissions.parse('cw'), expiresOn: new Date(Date.now() + 15 * 60 * 1000) });\n",
      'lib/c.py': "sas = generate_blob_sas(permission=BlobSasPermissions(write=True), expiry=datetime.utcnow() + timedelta(minutes=10))\n",
      'd.sh': 'az storage blob generate-sas -n x --permissions r --expiry 2099-01-01\naz storage blob generate-sas -n x --permissions w --expiry "$END"\n',
    });
  });
});

it('leaves to hardcoded-secret what it finds itself, and reads big files quickly', async () => {
  const line = `  api_token = "${TOKEN}"`;
  expect(scanTextForSecrets(line)).toHaveLength(1);
  await quiet({ 'main.tf': `resource "x" "y" {\n${line}\n}\n` });
  const big = 'var a="key:Password=Server=sig=AccountKey,";'.repeat(20_000);
  const blank = '\n'.repeat(60_000);
  const root = makeProject({ 'api/blank.py': `token = 1\n${blank}x = 1\n`, 'k8s/blank.yaml': `token: 1\n${blank}x: 1\n`, 'public/app.js': big, 'data.json': `{"a":"${'passwordServer=x;'.repeat(40_000)}"}`, 'blob.txt': `${'a'.repeat(400_000)}==sig=${'sig='.repeat(100_000)}` });
  await indexProject(root);
  const graph = ProjectGraph.load(root);
  const start = workDone();
  expect(cloudSecrets(hardcodedSecret, graph)).toEqual([]);
  expect(workDone() - start).toBeLessThan(2_000);
});

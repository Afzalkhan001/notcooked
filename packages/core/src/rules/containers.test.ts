// Secrets inside container images, and containers and accounts that can take over the server.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { cleanupProjects, FAKE_AWS_KEY, makeProject } from '../test-helpers.js';
import type { Finding } from '../types.js';
import { hostAccess, secretInImage } from './containers.js';
import type { Rule } from './rule.js';

afterAll(cleanupProjects);

type Files = Record<string, string>;
const run = async (rule: Rule, files: Files): Promise<Finding[]> => {
  const root = makeProject(files);
  await indexProject(root);
  return rule.run({ graph: ProjectGraph.load(root), setting: {}, online: false });
};
const at = async (rule: Rule, files: Files) => (await run(rule, files)).map((f) => `${f.file}:${f.line} ${f.severity}`).sort();
const image = (files: Files) => at(secretInImage, files);
const docker = (text: string, more: Files = {}) => image({ Dockerfile: text, ...more });
const host = (files: Files) => at(hostAccess, files);
/** Every case by name, so that a failure says which one it is. */
const table = async (check: (files: Files) => Promise<string[]>, cases: Record<string, [Files, string[]]>) => {
  for (const [name, [files, expected]] of Object.entries(cases)) expect([name, await check(files)]).toEqual([name, expected]);
};

const REAL = 'k3J9xQ2mLpR7tVz8';
const ENV = `DATABASE_URL=postgresql://app:${REAL}@db.shop.io:5432/app\nPORT=3000\n`;

describe('secret-in-image: Dockerfile', () => {
  it('finds secrets in ARG, ENV and RUN, once for each secret', async () => {
    expect(await docker('FROM node:22\nARG AWS_SECRET_ACCESS_KEY\nRUN npm ci\n')).toEqual(['Dockerfile:2 high']);
    expect(await docker('FROM node:22\nARG STRIPE_SECRET_KEY\nENV STRIPE_SECRET_KEY=$STRIPE_SECRET_KEY\n')).toEqual(['Dockerfile:2 high']);
    expect(await docker('FROM node:22\nARG KEY\nENV PORT=3000 \\\n    # for the server\n    JWT_SECRET="${KEY}"\n')).toEqual(['Dockerfile:5 high']);
    expect(await docker('FROM node:22\nARG NPM_TOKEN\nRUN echo "//registry.npmjs.org/:_authToken=${NPM_TOKEN}" > .npmrc && npm ci && rm .npmrc\n')).toEqual(['Dockerfile:2 high']);
    expect(await docker(`FROM node:22\nENV JWT_SECRET ${REAL}\n`)).toEqual(['Dockerfile:2 high']);
    expect(await docker(`FROM node:22\nRUN npm config set //registry.npmjs.org/:_authToken=${REAL} \\\n  && npm ci\nRUN git clone https://me:${REAL}1@github.com/a/b\n`)).toEqual(['Dockerfile:2 high', 'Dockerfile:4 high']);
    expect(await docker(`FROM node:22\nRUN apt-get update && \\\n  API_KEY=${REAL} npm run build\n`)).toEqual(['Dockerfile:3 high']);
    expect(await docker('FROM node:22\nARG NPM_TOKEN=""\nENV NPM_TOKEN=${NPM_TOKEN}\n')).toEqual(['Dockerfile:2 high']);
    for (const name of ['GH_PAT', 'DATABASE_URL', 'SECRET_KEY_BASE', 'SSH_PRIVATE_KEY', 'SENTRY_AUTH_TOKEN', 'npm_token', 'OPENAI_API_KEY', 'DB_PASS']) expect([name, await docker(`FROM a\nARG ${name}\n`)]).toEqual([name, ['Dockerfile:2 high']]);
  });

  it('accepts names that only sound secret, public keys and values that only keep the build happy', async () => {
    for (const line of [
      'ARG NODE_ENV', 'ARG VERSION=1.2.3', 'ARG NEXT_PUBLIC_API_URL', 'ARG NEXT_PUBLIC_SUPABASE_ANON_KEY', 'ARG VITE_FIREBASE_API_KEY', 'ARG STRIPE_PUBLISHABLE_KEY', 'ARG POSTHOG_KEY', 'ARG SUPABASE_ANON_KEY',
      'ARG TOKEN_EXPIRY', 'ENV PASSWORD_MIN_LENGTH=12', 'ARG SECRET_NAME', 'ENV DB_PASSWORD_FILE=/run/secrets/db', 'ARG PUBLIC_KEY', 'ARG AWS_ACCESS_KEY_ID', 'ENV MAX_TOKENS=4096', 'ENV TOKENIZERS_PARALLELISM=false', 'ENV KEYCLOAK_URL=https://id.shop.io',
      'ENV GPG_KEY 7169605F62C751356D054A26A821E680E5FA6305', 'ENV GOOGLE_APPLICATION_CREDENTIALS=/app/key1234567890.json',
      'ENV API_KEY=""', 'ENV POSTGRES_PASSWORD=postgres', 'ENV DATABASE_URL=postgresql://x:x@localhost/x', 'ARG DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy1"', 'ARG JWT_SECRET=build-time-only-1234',
      'RUN SECRET_KEY_BASE_DUMMY=1 ./bin/rails assets:precompile', 'RUN SECRET_KEY=build-only python manage.py collectstatic --noinput',
      'RUN --mount=type=secret,id=npmrc,target=/root/.npmrc npm ci', 'RUN --mount=type=secret,id=t NPM_TOKEN=$(cat /run/secrets/t) npm ci', 'RUN curl https://deb.nodesource.com/setup_22.x | bash -', 'RUN git clone https://deploy-bot-2024@github.com/a/b', 'RUN npm i -g pnpm@9.12.3-abcdef12345',
      '# ARG NPM_TOKEN',
      // Without an ARG of that name Docker fills in nothing.
      'ENV STRIPE_SECRET_KEY=$STRIPE_SECRET_KEY',
    ]) expect([line, await docker(`FROM node:22\n${line}\nCMD ["node", "."]\n`)]).toEqual([line, []]);
    // Already reported by hardcoded-secret
    expect(await docker(`FROM node:22\nENV AWS_SECRET_KEY=${FAKE_AWS_KEY}\n`)).toEqual([]);
    expect(await docker('FROM node:22\nRUN python3 <<EOF\nfrom os import path\nEOF\nARG NPM_TOKEN\n')).toEqual(['Dockerfile:5 high']);
  });

  it('knows which stages reach the image', async () => {
    const two = (last: string, first = 'ARG NPM_TOKEN\nRUN npm ci') => docker(`FROM node:22 AS build\nWORKDIR /app\n${first}\n${last}`);
    expect(await two('FROM node:22-slim\nCOPY --from=build /app/dist ./dist\n')).toEqual([]);
    expect(await two('FROM build\nCMD ["node", "."]\n')).toEqual(['Dockerfile:3 high']);
    expect(await docker('ARG NPM_TOKEN\nFROM node:22\nRUN npm ci\n')).toEqual([]);
    expect(await docker('ARG NPM_TOKEN\nFROM node:22\nARG NPM_TOKEN\nRUN npm ci\n')).toEqual(['Dockerfile:3 high']);
    const env = 'FROM node:22 AS build\nWORKDIR /app\nCOPY . .\nRUN npm run build\nFROM node:22-slim\nCOPY --from=build /app/.env ./.env\n';
    expect(await docker(env)).toEqual(['Dockerfile:6 high']);
    expect(await docker(env, { '.env': ENV })).toEqual(['Dockerfile:6 high']);
    expect(await docker(env.replace('RUN', 'RUN cp .env.example .env &&'))).toEqual([]);
    const copied = (last: string) => docker(`FROM node:22 AS build\nWORKDIR /app\nCOPY . .\nRUN npm run build\nFROM node:22-slim\nWORKDIR /app\n${last}\n`, { '.env': ENV });
    expect(await copied('COPY --from=build /app/dist ./dist')).toEqual([]);
    expect(await copied('COPY --from=build /app ./')).toEqual(['Dockerfile:3 medium']);
    expect(await copied('COPY --from=0 /app/.next/standalone ./')).toEqual(['Dockerfile:3 medium']);
  });

  it('finds secret files that are copied by name', async () => {
    const copy = (src: string, more: Files = {}) => docker(`FROM node:22\nWORKDIR /app\nCOPY ${src}\n`, more);
    for (const src of ['.env .', '--chown=node:node .env.production ./', '[".env", "/app/"]', 'gcp-key.json /app/', 'service-account.json .', 'id_rsa /root/.ssh/id_rsa', '.aws /root/.aws', 'certs/server.key /etc/ssl/', 'config/master.key config/']) expect([src, await copy(src)]).toEqual([src, ['Dockerfile:3 high']]);
    for (const src of ['.env.example .env', 'package.json .', 'firebase.json .', 'google-services.json .', 'certs/ca.pem /etc/ssl/', 'rds-global-bundle.pem .', '.npmrc .', 'tsconfig.key.json .', '--from=certs /etc/ssl/certs/ca.pem /etc/ssl/']) expect([src, await copy(src)]).toEqual([src, []]);
    expect(await copy('.env .', { '.env': ENV })).toEqual(['Dockerfile:3 high']);
    expect(await copy('.env* ./', { '.env.local': ENV, '.env.example': ENV })).toEqual(['Dockerfile:3 high']);
    expect(await copy('.env* ./', { '.github/workflows/d.yml': 'on: push\njobs:\n  a:\n    steps:\n      - run: docker build .\n' })).toEqual([]);
    expect(await copy('.env.production .', { '.env.production': 'NEXT_PUBLIC_API_URL=https://shop.io\nVITE_SUPABASE_ANON_KEY=abc\n' })).toEqual([]);
    expect(await copy('.env .', { '.env.example': 'PORT=3000\n' })).toEqual([]);
    expect(await copy('.env .', { '.dockerignore': '.env*\n' })).toEqual([]);
    expect(await copy('.npmrc .', { '.npmrc': `//registry.npmjs.org/:_authToken=${REAL}\n` })).toEqual(['Dockerfile:3 high']);
    expect(await copy('.npmrc .', { '.npmrc': '//registry.npmjs.org/:_authToken=${NPM_TOKEN}\nengine-strict=true\n' })).toEqual([]);
    expect(await copy('apt.key /tmp/', { 'apt.key': '-----BEGIN PGP PUBLIC KEY BLOCK-----\n' })).toEqual([]);
  });

  it('finds a real .env file that goes along with the code', async () => {
    const all = (more: Files, text = 'FROM node:22\nWORKDIR /app\nCOPY . .\nRUN rm -f .env\n') => docker(text, more);
    expect(await all({ '.env': ENV })).toEqual(['Dockerfile:3 medium']);
    expect(await all({ '.env': ENV, '.gitignore': '.env\n', '.dockerignore': 'node_modules\n' })).toEqual(['Dockerfile:3 medium']);
    expect(await all({ 'api/.env': ENV, '.dockerignore': '.env\n' })).toEqual(['Dockerfile:3 medium']);
    expect(await docker('FROM node:22\nCOPY api/ /app\n', { 'api/.env': ENV })).toEqual(['Dockerfile:2 medium']);
    await table(image, {
      'ignored': [{ Dockerfile: 'FROM a\nCOPY . .\n', '.env': ENV, '.dockerignore': '# files\n.env*\n' }, []],
      'ignored everywhere': [{ Dockerfile: 'FROM a\nCOPY . .\n', 'api/.env': ENV, '.dockerignore': '**/.env\n' }, []],
      'only some folders allowed': [{ Dockerfile: 'FROM a\nCOPY . .\n', '.env': ENV, '.dockerignore': '*\n!src\n!package.json\n' }, []],
      'taken out of the list again': [{ Dockerfile: 'FROM a\nCOPY . .\n', '.env': ENV, '.dockerignore': '.env*\n!.env\n' }, ['Dockerfile:2 medium']],
      'a list for one Dockerfile': [{ 'docker/api.Dockerfile': 'FROM a\nCOPY package.json .\nCOPY . .\n', 'package.json': '{}', '.env': ENV, 'docker/api.Dockerfile.dockerignore': '.env\n' }, []],
      'made-up values': [{ Dockerfile: 'FROM a\nCOPY . .\n', '.env': 'DATABASE_URL=postgresql://postgres:postgres@localhost:5432/app\nAPI_KEY=\n' }, []],
      'only the source is copied': [{ Dockerfile: 'FROM a\nCOPY src ./src\n', 'src/a.js': '', '.env': ENV }, []],
      'built by a pipeline': [{ Dockerfile: 'FROM a\nCOPY . .\n', '.env': ENV, '.github/workflows/d.yml': 'on: push\njobs:\n  a:\n    steps:\n      - uses: docker/build-push-action@v6\n' }, []],
      'built by the host from git': [{ Dockerfile: 'FROM a\nCOPY . .\n', '.env': ENV, 'render.yaml': 'services: []\n' }, []],
      'compose names the folder': [{ 'docker/Dockerfile': 'FROM a\nCOPY . .\n', 'compose.yaml': 'services:\n  web:\n    build:\n      context: ./web\n      dockerfile: ../docker/Dockerfile\n', '.env': ENV, 'web/index.js': '' }, []],
      'documented, and built by hand': [{ Dockerfile: 'FROM a\nCOPY . .\n', '.env.example': 'STRIPE_SECRET_KEY=\n', 'release.sh': 'docker build -t shop .\ndocker push shop\n' }, ['Dockerfile:2 low']],
      'documented, and nobody knows who builds it': [{ Dockerfile: 'FROM a\nCOPY . .\n', '.env.example': 'STRIPE_SECRET_KEY=\n' }, []],
    });
  });

  it('is milder where the image stays with the host, and silent for practice files', async () => {
    expect(await docker('FROM node:22\nARG DATABASE_URL\nRUN npx prisma generate\n', { 'railway.json': '{}' })).toEqual(['Dockerfile:2 medium']);
    expect(await docker('FROM node:22\nARG DATABASE_URL\n', { 'railway.json': '{}', 'release.sh': 'docker push shop\n' })).toEqual(['Dockerfile:2 high']);
    expect(await image({ 'Dockerfile.dev': 'FROM a\nARG NPM_TOKEN\n', '.devcontainer/Dockerfile': 'FROM a\nARG NPM_TOKEN\n', 'examples/Dockerfile': 'FROM a\nCOPY .env .\n' })).toEqual([]);
  });
});

describe('secret-in-image: who passes it', () => {
  it('reads compose, scripts, pipelines, bake files, Terraform and code', async () => {
    const compose = (args: string) => ({ 'compose.yaml': `services:\n  web:\n    build:\n      context: .\n      args:\n${args}` });
    const action = (args: string) => ({ '.github/workflows/d.yml': `on: push\njobs:\n  a:\n    steps:\n      - uses: docker/build-push-action@v6\n        with:\n          push: true\n          ${args}\n` });
    await table(image, {
      'compose map': [compose('        NODE_ENV: production\n        DATABASE_URL: ${DATABASE_URL}\n'), ['compose.yaml:7 high']],
      'compose list': [compose('        - NPM_TOKEN\n'), ['compose.yaml:6 high']],
      'compose, made up': [compose('        DATABASE_URL: postgresql://x:x@localhost/x\n        API_KEY: ""\n        NEXT_PUBLIC_KEY: ${NEXT_PUBLIC_KEY}\n'), []],
      'compose, at run time': [{ 'compose.yaml': 'services:\n  web:\n    build: .\n    env_file: .env\n    environment:\n      DATABASE_URL: ${DATABASE_URL}\n' }, []],
      'compose, as a secret': [{ 'compose.yaml': 'services:\n  web:\n    build:\n      context: .\n      secrets: [npm_token]\nsecrets:\n  npm_token:\n    environment: NPM_TOKEN\n' }, []],
      'script': [{ 'deploy.sh': 'docker build \\\n  --build-arg NPM_TOKEN=$NPM_TOKEN .\n' }, ['deploy.sh:2 high']],
      'script, quotes': [{ 'package.json': '{\n  "scripts": {\n    "image": "docker buildx build --build-arg=\'API_KEY=$API_KEY\' ."\n  }\n}' }, ['package.json:3 high']],
      'script, harmless': [{ 'deploy.sh': 'docker build --build-arg VERSION=$TAG --build-arg JWT_SECRET=dummy .\ndocker build --secret id=npm,env=NPM_TOKEN .\n' }, []],
      'GitHub Actions': [action('build-args: |\n            NODE_ENV=production\n            DATABASE_URL=${{ secrets.DATABASE_URL }}'), ['.github/workflows/d.yml:10 high']],
      'GitHub Actions, one': [action('build-args: NPM_TOKEN=${{ secrets.NPM_TOKEN }}'), ['.github/workflows/d.yml:8 high']],
      'GitHub Actions, token of the run': [action('build-args: GITHUB_TOKEN=${{ secrets.GITHUB_TOKEN }}'), []],
      'GitHub Actions, as a secret': [action('secrets: NPM_TOKEN=${{ secrets.NPM_TOKEN }}'), []],
      'Cloud Build': [{ 'cloudbuild.yaml': "steps:\n  - name: gcr.io/cloud-builders/docker\n    args: ['build', '--build-arg', 'API_KEY=$_API_KEY', '.']\n" }, ['cloudbuild.yaml:3 high']],
      'bake': [{ 'docker-bake.hcl': 'target "app" {\n  args = {\n    NPM_TOKEN = NPM_TOKEN\n    API_KEY = ""\n  }\n}\n' }, ['docker-bake.hcl:3 high']],
      'Terraform': [{ 'main.tf': 'resource "docker_image" "app" {\n  build {\n    context = "."\n    build_args = {\n      API_KEY = var.api_key\n    }\n  }\n}\n' }, ['main.tf:5 high']],
      'SAM': [{ 'template.yaml': 'Resources:\n  F:\n    Type: AWS::Serverless::Function\n    Metadata:\n      DockerBuildArgs:\n        API_KEY: !Ref ApiKey\n        STAGE: prod\n' }, ['template.yaml:6 high']],
      'CDK': [{ 'stack.ts': "lambda.DockerImageCode.fromImageAsset('.', {\n  buildArgs: { STAGE: 'prod', API_KEY: process.env.API_KEY! },\n});\n// buildArgs: { DB_PASSWORD: x }\n" }, ['stack.ts:2 high']],
      'CDK in Python': [{ 'stack.py': 'DockerImageAsset(self, "x", directory=".",\n    build_args={"NPM_TOKEN": os.environ["NPM_TOKEN"], "API_KEY": "dummy"})\n' }, ['stack.py:2 high']],
    });
  });

  it('reports one place when the Dockerfile is there, and follows what is passed', async () => {
    const script = { 'deploy.sh': 'docker build --build-arg NPM_TOKEN=$NPM_TOKEN .\n' };
    expect(await docker('FROM node:22\nARG NPM_TOKEN\n', script)).toEqual(['Dockerfile:2 high']);
    expect(await docker('FROM node:22\nARG NPM_TOKEN=dummy\n', script)).toEqual(['Dockerfile:2 high']);
    expect(await docker('FROM node:22 AS build\nARG NPM_TOKEN\nFROM node:22\nCOPY --from=build /app/dist /app\n', script)).toEqual([]);
    expect(await docker('FROM node:22\nARG JWT_SECRET\n', { 'deploy.sh': 'docker build --build-arg JWT_SECRET=dummy .\n' })).toEqual([]);
  });

  it('never prints the value', async () => {
    const all = await run(secretInImage, { Dockerfile: `FROM a\nENV JWT_SECRET=${REAL}\nRUN curl -H "Authorization: Bearer ${REAL}" https://x.io\nCOPY . .\n`, '.env': ENV });
    expect(all).toHaveLength(3);
    expect(JSON.stringify(all)).not.toContain(REAL);
  });
});

describe('host-access: containers', () => {
  const compose = (app: string, file = 'compose.yaml', name = 'app') => ({ [file]: `services:\n  ${name}:\n${app.replace(/^/gm, '    ')}\n` });
  const sock = 'volumes: ["/var/run/docker.sock:/var/run/docker.sock"]';

  it('finds what a service of the project may do to the server', async () => {
    await table(host, {
      'socket': [compose(`build: .\n${sock}`), ['compose.yaml:4 high']],
      'socket, read-only': [compose('build: .\nvolumes:\n  - ./data:/data\n  - ${SOCK:-/var/run/docker.sock}:/var/run/docker.sock:ro'), ['compose.yaml:6 high']],
      'socket, long form': [compose('build:\n  context: ./api\nvolumes:\n  - type: bind\n    source: /var/run/docker.sock\n    target: /var/run/docker.sock'), ['compose.yaml:7 high']],
      'privileged': [compose('build: .\nprivileged: true'), ['compose.yaml:4 high']],
      'every right': [compose('build: .\ncap_add: [ALL]'), ['compose.yaml:4 high']],
      'whole disk': [compose('build: .\nvolumes: ["/:/host"]'), ['compose.yaml:4 high']],
      'whole disk, read-only': [compose('build: .\nvolumes: ["/:/host:ro"]'), ['compose.yaml:4 medium']],
      'programs of the server': [compose('build: .\npid: host'), ['compose.yaml:4 medium']],
      'names that look like a tool or a test': [{ 'compose.yaml': ['hotel-api', 'falcon', 'sandbox', 'agent', 'contract-runner'].map((n, i) => `${i ? '' : 'services:\n'}  ${n}:\n    build: ./${n}\n    privileged: true\n`).join('') }, [4, 7, 10, 13, 16].map((n) => `compose.yaml:${n} high`).sort()],
      'worst one only': [compose(`build: .\npid: host\n${sock}\nprivileged: true`), ['compose.yaml:6 high']],
      'an image built in another file': [{ ...compose(`image: ghcr.io/acme/shop:1\n${sock}`, 'compose.prod.yaml'), ...compose('build: .\nimage: shop') }, ['compose.prod.yaml:4 high']],
    });
  });

  it('accepts ordinary mounts, tools that need the rights, and practice files', async () => {
    await table(host, {
      'ordinary': [compose('build: .\nprivileged: false\ncap_add: [NET_ADMIN]\npid: "service:db"\nvolumes:\n  - ./data:/data\n  - db:/var/lib/app\n  - /etc/localtime:/etc/localtime:ro\n  - /etc/letsencrypt:/etc/letsencrypt\n  - /srv/uploads:/uploads'), []],
      'traefik': [compose(`image: traefik:v3\n${sock}`), []],
      'portainer': [compose(`image: portainer/portainer-ce\n${sock}`), []],
      'an unknown tool': [compose(`image: acme/monitor\n${sock}`), []],
      'own proxy for the socket': [compose(`build: ./docker-socket-proxy\n${sock}`, undefined, 'docker-socket-proxy'), []],
      'node-exporter': [compose('image: prom/node-exporter\npid: host\nvolumes: ["/:/host:ro,rslave"]'), []],
      'tests': [compose(`build: .\n${sock}`, undefined, 'integration-tests'), []],
      'profile': [compose(`build: .\n${sock}\nprofiles: [dev]`), []],
      'dev file': [compose(`build: .\n${sock}`, 'compose.dev.yaml'), []],
      'devcontainer': [compose(`build: .\n${sock}`, '.devcontainer/compose.yaml'), []],
      'a comment': [compose('build: .\n# privileged: true'), []],
    });
    const two = `services:\n  api:\n    build: .\n    ${sock}\n  worker:\n    build: .\n    ${sock}\n`;
    expect(await host({ 'compose.yaml': two })).toEqual(['compose.yaml:4 high', 'compose.yaml:7 high']);
    expect(await host({ 'compose.yaml': two, 'package.json': '{"dependencies":{"dockerode":"4"}}' })).toEqual(['compose.yaml:4 low']);
  });

  it('finds full rights for an image from somewhere else, in a file that runs on a server', async () => {
    const device = (image: string, more = 'privileged: true') => compose(`image: ${image}\n${more}`, 'docker-compose.prod.yml', 'scanner');
    await table(host, {
      'by the name of the file': [device('acme/label-scanner:2'), ['docker-compose.prod.yml:4 medium']],
      'every right': [device('acme/label-scanner:2', 'cap_add:\n  - ALL'), ['docker-compose.prod.yml:4 medium']],
      'by the web server beside it': [{ 'compose.yaml': 'services:\n  scanner:\n    image: acme/label-scanner\n    privileged: true\n  web:\n    image: caddy:2\n    ports: ["443:443"]\n' }, ['compose.yaml:4 medium']],
      'one device': [device('acme/label-scanner:2', 'devices: ["/dev/usb/lp0"]\ncap_add: [SYS_RAWIO]'), []],
      'off': [device('acme/label-scanner:2', 'privileged: false'), []],
      'a tool that needs it': [device('tailscale/tailscale'), []],
      'nobody knows where it runs': [compose('image: acme/label-scanner\nprivileged: true'), []],
      'on a laptop': [compose('image: acme/label-scanner\nprivileged: true\nrestart: always', 'compose.dev.yaml'), []],
      'in the folder that is shipped': [{ 'deploy/compose.yaml': 'services:\n  api:\n    image: ghcr.io/acme/api:3\n  scales:\n    image: weighco/scale-bridge:2\n    restart: always\n    privileged: true\n' }, ['deploy/compose.yaml:7 medium']],
      'only developers start it': [device('acme/label-scanner:2', 'privileged: true\nprofiles: ["dev"]'), []],
      // What a mount is for, only the maker of the image knows.
      'socket': [device('acme/label-scanner:2', sock), []],
    });
  });

  it('finds the socket of the container engine in a program on every server', async () => {
    const daemon = (image: string, socket: string, name = 'cleaner', kind = 'DaemonSet') => ({ 'k8s/node.yaml': `apiVersion: apps/v1\nkind: ${kind}\nmetadata:\n  name: ${name}\nspec:\n  template:\n    spec:\n      containers:\n        - name: main\n          image: ${image}\n          volumeMounts: [{ name: s, mountPath: /s }]\n      volumes:\n        - name: s\n          hostPath:\n            path: ${socket}\n` });
    const web = { '.github/workflows/ship.yml': 'on: push\njobs:\n  ship:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: docker/build-push-action@v6\n        with:\n          push: true\n          tags: ghcr.io/acme/web:4\n' };
    await table(host, {
      'containerd, private registry': [daemon('123456789012.dkr.ecr.eu-west-1.amazonaws.com/cleaner:1', '/run/containerd/containerd.sock'), ['k8s/node.yaml:15 high']],
      'the same place as the app': [{ ...web, ...daemon('ghcr.io/acme/cleaner:1', '/var/run/docker.sock') }, ['k8s/node.yaml:15 high']],
      'k3s, built here': [{ ...daemon('cleaner:1', '/run/k3s/containerd/containerd.sock'), 'release.sh': 'docker build -t cleaner:1 ./cleaner\n' }, ['k8s/node.yaml:15 high']],
      'the folder of the socket': [daemon('shop.azurecr.io/cleaner:1', '/var/run/crio'), ['k8s/node.yaml:15 high']],
      'in an ordinary app': [daemon('ghcr.io/acme/web:1', '/run/containerd/containerd.sock', 'web', 'Deployment'), ['k8s/node.yaml:15 high']],
      'somebody else’s agent': [{ ...web, ...daemon('docker.io/other/agent:1', '/run/containerd/containerd.sock') }, []],
      'a known agent': [daemon('shop.azurecr.io/mirror/fluent-bit:3', '/run/containerd/containerd.sock', 'logs'), []],
      'another folder': [daemon('shop.azurecr.io/cleaner:1', '/var/log'), []],
      'Terraform': [{ 'main.tf': 'resource "kubernetes_daemonset" "cleaner" {\n  spec {\n    template {\n      spec {\n        container {\n          name = "main"\n          image = "shop.azurecr.io/cleaner:1"\n        }\n        volume {\n          name = "s"\n          host_path {\n            path = "/run/containerd/containerd.sock"\n          }\n        }\n      }\n    }\n  }\n}\n' }, ['main.tf:12 high']],
    });
  });

  it('reads Kubernetes, Terraform, CloudFormation and Pulumi', async () => {
    const pod = (spec: string, kind = 'Deployment', name = 'api') => ({ 'k8s/app.yaml': `apiVersion: apps/v1\nkind: ${kind}\nmetadata:\n  name: ${name}\nspec:\n  template:\n    spec:\n${spec.replace(/^/gm, '      ')}\n` });
    const task = (more: string, c = 'privileged = true') => ({ 'main.tf': `resource "aws_ecs_task_definition" "api" {\n  ${more}\n  container_definitions = jsonencode([{\n    name = "api"\n    image = "api:1"\n    ${c}\n  }])\n}\n` });
    const app = 'containers:\n  - name: api\n    image: ghcr.io/acme/api:1';
    await table(host, {
      'privileged': [pod(`${app}\n    securityContext:\n      privileged: true`), ['k8s/app.yaml:12 high']],
      'socket': [pod(`${app}\nvolumes:\n  - name: s\n    hostPath:\n      path: /var/run/docker.sock`), ['k8s/app.yaml:14 high']],
      'whole disk, read-only': [pod(`${app}\n    volumeMounts: [{ name: d, mountPath: /host, readOnly: true }]\nvolumes:\n  - name: d\n    hostPath: { path: / }`), ['k8s/app.yaml:14 medium']],
      'hostPID': [pod(`hostPID: true\n${app}`), ['k8s/app.yaml:8 medium']],
      'ordinary': [pod(`${app}\n    securityContext:\n      privileged: false\nvolumes:\n  - name: s\n    emptyDir: {}\n  - name: d\n    hostPath: { path: /mnt/data }`), []],
      'nothing written': [pod(app), []],
      'on every server': [pod(`${app}\n    securityContext: { privileged: true }`, 'DaemonSet'), []],
      'an agent': [pod(`${app}\n    securityContext: { privileged: true }`, 'Deployment', 'gitlab-runner'), []],
      'only the start-up container': [pod(`initContainers:\n  - name: sysctl\n    image: busybox\n    securityContext: { privileged: true }\n${app}`), []],
      'Docker beside a runner': [pod(`${app}\n  - name: dind\n    image: docker:dind\n    securityContext: { privileged: true }\n    volumeMounts: [{ name: s, mountPath: /run }]\nvolumes:\n  - name: s\n    hostPath: { path: /var/run }`), []],
      'somebody else’s bundle': [{ 'k8s/app.yaml': `${pod(`${app}\n    securityContext: { privileged: true }`)['k8s/app.yaml']}---\napiVersion: apiextensions.k8s.io/v1\nkind: CustomResourceDefinition\nmetadata:\n  name: a\n` }, []],
      'ECS': [task('requires_compatibilities = ["EC2"]'), ['main.tf:6 high']],
      'ECS on Fargate refuses it': [task('requires_compatibilities = ["FARGATE"]'), []],
      'ECS, off': [task('', 'privileged = false'), []],
      'ECS, mount': [task('volume {\n    name = "s"\n    host_path = "/var/run/docker.sock"\n  }', ''), ['main.tf:4 high']],
      'ECS as text': [{ 'main.tf': 'resource "aws_ecs_task_definition" "api" {\n  container_definitions = <<EOF\n[\n  { "name": "api", "image": "${var.image}",\n    "privileged": true }\n]\nEOF\n}\n' }, ['main.tf:5 high']],
      'CloudFormation': [{ 't.yaml': 'Resources:\n  Task:\n    Type: AWS::ECS::TaskDefinition\n    Properties:\n      ContainerDefinitions:\n        - Name: api\n          Privileged: true\n' }, ['t.yaml:7 high']],
      'Terraform for Kubernetes': [{ 'main.tf': 'resource "kubernetes_deployment_v1" "api" {\n  spec {\n    template {\n      spec {\n        container {\n          name = "api"\n          security_context {\n            privileged = var.p\n          }\n        }\n      }\n    }\n  }\n}\nvariable "p" {\n  default = true\n}\n' }, ['main.tf:8 high']],
      'Pulumi': [{ 'index.ts': "import * as k8s from '@pulumi/kubernetes';\nnew k8s.apps.v1.Deployment('api', {\n  spec: { template: { spec: { containers: [{ name: 'api', image: 'api',\n    securityContext: { privileged: true } }] } } },\n});\n" }, ['index.ts:4 high']],
      'CodeBuild needs it to build images': [{ 'main.tf': 'resource "aws_codebuild_project" "b" {\n  environment {\n    privileged_mode = true\n  }\n}\n' }, []],
    });
  });

  it('finds Docker and the cluster opened to everyone from a script', async () => {
    expect(await host({ 'setup.sh': 'dockerd -H tcp://0.0.0.0:2375 -H unix:///var/run/docker.sock &\nkubectl proxy --address=0.0.0.0 --accept-hosts=\'.*\'\n' })).toEqual(['setup.sh:1 critical', 'setup.sh:2 high']);
    expect(await host({ 'setup.sh': 'dockerd -H tcp://0.0.0.0:2376 --tlsverify\ndockerd -H tcp://127.0.0.1:2375\nkubectl proxy\nkubectl proxy --address=127.0.0.1\n', 'scripts/dev.sh': 'kubectl proxy --address=0.0.0.0\n' })).toEqual([]);
  });
});

describe('host-access: accounts of the cluster', () => {
  const binding = (role: string, subject: string, more = '', kind = 'ClusterRoleBinding') => `apiVersion: rbac.authorization.k8s.io/v1\nkind: ${kind}\nmetadata:\n  name: app\nroleRef:\n  kind: ClusterRole\n  name: ${role}\nsubjects:\n  - ${subject}\n${more}`;
  const sa = (name: string, ns = 'shop') => `{ kind: ServiceAccount, name: ${name}, namespace: ${ns} }`;
  const group = (name: string) => `{ kind: Group, name: "${name}" }`;
  const on = async (text: string, file = 'k8s/rbac.yaml') => (await host({ [file]: text })).map((f) => f.replace(`${file}:`, ''));
  const role = (rule: string, name = 'shop') => `---\napiVersion: rbac.authorization.k8s.io/v1\nkind: ClusterRole\nmetadata:\n  name: ${name}\nrules:\n  - ${rule}\n`;
  const STAR = '{ apiGroups: ["*"], resources: ["*"], verbs: ["*"] }';

  it('finds accounts of the app that may do everything', async () => {
    expect(await on(binding('cluster-admin', sa('default')))).toEqual(['7 high']);
    expect(await on(binding('cluster-admin', sa('api')))).toEqual(['7 high']);
    expect(await on(binding('cluster-admin', group('system:serviceaccounts')))).toEqual(['7 high']);
    expect(await on(binding('shop', sa('api'), role(STAR)))).toEqual(['16 high']);
    expect(await on(role(STAR))).toEqual(['7 medium']);
    for (const ok of [
      binding('cluster-admin', sa('default'), '', 'RoleBinding'), binding('view', sa('api')), binding('shop', sa('api'), role('{ apiGroups: [""], resources: [pods], verbs: [get, list] }')),
      binding('cluster-admin', sa('admin-user', 'kubernetes-dashboard')), binding('cluster-admin', sa('github-deployer')), binding('cluster-admin', sa('default', 'kube-system')), binding('cluster-admin', '{ kind: User, name: ana@shop.io }'), binding('cluster-admin', group('platform-team')),
      binding('argocd', sa('argocd-server'), role(STAR, 'argocd')),
    ]) expect([ok, await on(ok)]).toEqual([ok, []]);
    expect(await on(binding('cluster-admin', sa('default')), 'test/kind/rbac.yaml')).toEqual([]);
    expect(await on(binding('manager-role', sa('api'), role(STAR, 'manager-role')), 'config/rbac/role.yaml')).toEqual([]);
  });

  it('finds rights for strangers', async () => {
    expect(await on(binding('view', '{ kind: User, name: "system:anonymous" }'))).toEqual(['9 critical']);
    expect(await on(binding('view', group('system:unauthenticated'), '', 'RoleBinding'))).toEqual(['9 critical']);
    for (const ok of ['system:discovery', 'system:public-info-viewer', 'system:service-account-issuer-discovery']) expect([ok, await on(binding(ok, group('system:unauthenticated')))]).toEqual([ok, []]);
    expect(await on(binding('health', group('system:unauthenticated'), role('{ nonResourceURLs: ["/healthz"], verbs: [get] }', 'health')))).toEqual([]);
    const everybody = (role: string, more: Files = {}) => host({ 'k8s/rbac.yaml': binding(role, group('system:authenticated')), ...more });
    const gke = { 'main.tf': 'resource "google_container_cluster" "main" {\n  name = "main"\n}\n' };
    expect(await everybody('view', gke)).toEqual(['k8s/rbac.yaml:9 critical']);
    expect(await everybody('system:basic-user', gke)).toEqual([]);
    expect(await everybody('cluster-admin')).toEqual(['k8s/rbac.yaml:9 medium']);
    expect(await everybody('view')).toEqual([]);
    // Images at gcr.io do not mean that the cluster runs at Google.
    expect(await everybody('view', { 'k8s/app.yaml': 'apiVersion: v1\nkind: Pod\nmetadata:\n  name: a\nspec:\n  containers: [{ name: a, image: gcr.io/distroless/nodejs22 }]\n' })).toEqual([]);
  });

  it('reads Terraform, Pulumi and kubectl', async () => {
    const tf = (kind: string, ref: string) => ({ 'main.tf': `resource "kubernetes_cluster_role_binding" "app" {\n  role_ref {\n    kind = "ClusterRole"\n    name = ${ref}\n  }\n  subject {\n    kind = "${kind}"\n    name = "api"\n  }\n}\nresource "kubernetes_cluster_role" "app" {\n  metadata {\n    name = "app"\n  }\n  rule {\n    api_groups = ["*"]\n    resources  = ["*"]\n    verbs      = ["*"]\n  }\n}\n` });
    expect(await host(tf('ServiceAccount', 'kubernetes_cluster_role.app.metadata[0].name'))).toEqual(['main.tf:15 high']);
    expect(await host(tf('Group', 'kubernetes_cluster_role.app.metadata[0].name'))).toEqual([]);
    expect(await host({ 'main.tf': tf('ServiceAccount', '"cluster-admin"')['main.tf'].split('resource "kubernetes_cluster_role" ')[0]! })).toEqual(['main.tf:4 high']);
    expect(await host({ 'index.ts': "import * as k8s from '@pulumi/kubernetes';\nnew k8s.rbac.v1.ClusterRoleBinding('app', {\n  roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: 'cluster-admin' },\n  subjects: [{ kind: 'ServiceAccount', name: 'default', namespace: 'shop' }],\n});\n" })).toEqual(['index.ts:3 high']);
    expect(await host({ 'setup.sh': 'kubectl create clusterrolebinding app --clusterrole=cluster-admin --serviceaccount=default:default\nkubectl create clusterrolebinding me --clusterrole=cluster-admin --user=$(gcloud config get-value account)\nkubectl create clusterrolebinding all --clusterrole cluster-admin --user system:anonymous\n' })).toEqual(['setup.sh:1 high', 'setup.sh:3 critical']);
  });
});

/** Both rules on one project: S for secret-in-image, H for host-access. */
type Case = [name: string, files: Files, expected: string[]];
const both = (cases: Case[]) =>
  it.each(cases)('%s', async (_name, files, expected) => {
    const found = [...(await run(secretInImage, files)), ...(await run(hostAccess, files))];
    expect(found.map((f) => `${f.rule === 'host-access' ? 'H' : 'S'} ${f.file}:${f.line}`).sort()).toEqual([...expected].sort());
    for (const secret of [KEY, PW]) expect(JSON.stringify(found)).not.toContain(secret);
  });
const KEY = 'q7Zk2Lm9Xv' + 'T4bR8sWd1N';
const PW = 'Xk9vQ2' + 'mLpR7tBz';
const wf = (steps: string, more = '') => ({ '.github/workflows/d.yml': `on: push\njobs:\n  b:\n    runs-on: ubuntu-latest\n    steps:\n${steps.replace(/^/gm, '      ')}\n${more}` });
const APP = { 'package.json': '{"name":"x"}', Dockerfile: 'FROM node:20\nWORKDIR /app\nCOPY . .\nRUN npm ci\n' };

describe('both rules: looks dangerous, but is fine', () =>
  both([
    [
      'Rails and Django dummies',
      {
        Dockerfile: 'FROM ruby:3.3-slim\nWORKDIR /rails\nRUN SECRET_KEY_BASE_DUMMY=1 ./bin/rails assets:precompile\n',
        'py/Dockerfile': 'FROM python:3.12\nENV GPG_KEY 7169605F62C751356D054A26A821E680E5FA6305\nRUN SECRET_KEY=not-a-real-secret-0123456789 python manage.py collectstatic --noinput\nRUN DJANGO_SECRET_KEY=temp-key-for-collectstatic-1 python manage.py compress\n',
        'py2/Dockerfile': 'FROM python:3.12\nENV SECRET_KEY="insecure_key_only_for_docker_1"\nENV JWT_SECRET=thisisnotused1234567890\n',
      },
      [],
    ],
    [
      'short-lived tokens of a pipeline',
      {
        Dockerfile: 'FROM node:20\nARG CI_JOB_TOKEN\nARG GITHUB_TOKEN\nRUN npm ci\n',
        '.gitlab-ci.yml': 'build:\n  script:\n    - docker build --build-arg CI_JOB_TOKEN --build-arg GITHUB_TOKEN=$CI_JOB_TOKEN -t $CI_REGISTRY_IMAGE .\n',
      },
      [],
    ],
    [
      'an object named build_args that has nothing to do with Docker',
      {
        'app/llm.py': 'import os\nbuild_args = {"api_key": os.environ["OPENAI_API_KEY"], "model": "gpt-5"}\nclient = OpenAI(**build_args)\n',
        'src/client.ts': 'const buildArgs = { apiKey: process.env.OPENAI_API_KEY, model };\nexport const client = make(buildArgs);\n',
      },
      [],
    ],
    [
      'a production target before a dev stage',
      {
        Dockerfile: `FROM node:20 AS base\nCOPY package.json .\nFROM base AS production\nRUN npm ci --omit=dev\nFROM base AS dev\nENV JWT_SECRET=${KEY}\nARG NPM_TOKEN\nRUN npm install\n`,
        'compose.yml': 'services:\n  api:\n    build:\n      context: .\n      target: production\n',
      },
      [],
    ],
    ['last stage for development', { Dockerfile: 'FROM node:20 AS base\nFROM base AS production\nCMD ["node", "a.js"]\nFROM base AS development\nARG NPM_TOKEN\nENV JWT_SECRET=abc\n', 'compose.yml': 'services:\n  web:\n    build: { context: ., target: development }\n' }, []],
    [
      'json files that only sound secret, and public keys',
      {
        Dockerfile: 'FROM node:20\nWORKDIR /app\nCOPY data/key.json data/credentials.json ./data/\nCOPY certs/ca.pem certs/jwt-public.pem certs/server.pem /etc/ssl/\nCOPY .ssh/known_hosts /root/.ssh/known_hosts\nCOPY id_rsa.pub /root/.ssh/authorized_keys\n',
        'data/key.json': '{ "hello": "Hello" }\n',
        'data/credentials.json': '{ "fields": ["name", "email"] }\n',
        'certs/server.pem': '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n',
      },
      [],
    ],
    [
      'build secrets in every format',
      {
        Dockerfile: '# syntax=docker/dockerfile:1\nFROM node:20\nRUN --mount=type=secret,id=npm_token,env=NPM_TOKEN npm ci\nRUN --mount=type=secret,id=sentry SENTRY_AUTH_TOKEN=$(cat /run/secrets/sentry) npm run build\nRUN --mount=type=ssh git clone git@github.com:acme/private.git\n',
        'compose.yml': 'services:\n  web:\n    build:\n      context: .\n      args:\n        NODE_ENV: production\n      secrets:\n        - npm_token\nsecrets:\n  npm_token:\n    environment: NPM_TOKEN\n',
        'deploy.sh': 'docker build --secret id=npm_token,env=NPM_TOKEN --build-arg GIT_SHA=$(git rev-parse HEAD) -t acme/web .\nfly deploy --build-secret NPM_TOKEN=$NPM_TOKEN\ndocker run -d -e STRIPE_SECRET_KEY=$STRIPE_SECRET_KEY acme/web\n',
        '.github/workflows/d.yml': 'on: push\njobs:\n  b:\n    steps:\n      - uses: docker/build-push-action@v6\n        with:\n          push: true\n          build-args: |\n            VERSION=${{ github.sha }}\n            NEXT_PUBLIC_SUPABASE_ANON_KEY=${{ secrets.ANON }}\n          secrets: |\n            npm_token=${{ secrets.NPM_TOKEN }}\n',
      },
      [],
    ],
    [
      'commands with words that sound secret',
      {
        Dockerfile:
          'FROM python:3.12\nRUN pip install jupyter-server-token cryptography==42.0.5 detect-secret zope.interface==5.4.0\nRUN npm i csrf-token connect-redis7 && npm i -g x-token eslint-config-airbnb-17\nRUN echo "SECRET_KEY=$(openssl rand -hex 32)" >> /etc/app.env\nRUN sed -i "s/^password .*/password required pam_unix2.so/" /etc/pam.d/common-password\nRUN curl -fsSL https://github.com/a/token/releases/download/v1.2.3/token_linux_amd64.tar.gz -o token.tgz\nRUN --mount=type=secret,id=my_npm_token_2024 npm ci\nRUN git clone https://github.com/acme/auth-token.git /opt/auth-token-2024abc\nRUN useradd --password "" --shell /bin/bash2 app1\nHEALTHCHECK CMD curl -f http://localhost/?token=abc\nENTRYPOINT ["java", "-Djava.security.egd=file:/dev/./urandom", "-jar", "app-1.0.0.jar"]\nCMD ["gunicorn", "--forwarded-allow-ips", "10.0.0.0/8", "--access-logfile", "-"]\n',
      },
      [],
    ],
    ['turborepo guide', { Dockerfile: 'FROM node:20-alpine AS base\nFROM base AS builder\nWORKDIR /app\nCOPY . .\nRUN turbo prune web --docker\nFROM base AS installer\nWORKDIR /app\nCOPY --from=builder /app/out/json/ .\nRUN yarn install\nCOPY --from=builder /app/out/full/ .\nARG TURBO_TEAM\nENV TURBO_TEAM=$TURBO_TEAM\nARG TURBO_TOKEN\nENV TURBO_TOKEN=$TURBO_TOKEN\nRUN yarn turbo run build --filter=web...\nFROM base AS runner\nUSER nextjs\nCOPY --from=installer /app/apps/web/.next/standalone ./\nCMD node apps/web/server.js\n' }, []],
    ['a file that the build stage writes and removes, or keeps to itself', { Dockerfile: 'FROM node:20 AS build\nARG NPM_TOKEN\nWORKDIR /app\nRUN echo "//registry.npmjs.org/:_authToken=${NPM_TOKEN}" > .npmrc && npm ci && rm -f .npmrc\nRUN echo "$NPM_TOKEN" > ~/.token\nRUN echo "$NPM_TOKEN" > /tmp/token\nFROM node:20\nCOPY --from=build /app /app\n' }, []],
    ['a builder stage that is built for its tests', { Dockerfile: 'FROM node:20 AS builder\nARG NPM_TOKEN\nRUN npm ci\nFROM node:20-slim AS runner\nCOPY --from=builder /app/dist /app\n', ...wf('- run: docker build --target builder --build-arg NPM_TOKEN=${{ secrets.NPM_TOKEN }} -t t .\n- run: docker build --target runner --build-arg NPM_TOKEN=${{ secrets.NPM_TOKEN }} -t t .') }, []],
    ['.env of a pipeline with public values', { ...APP, ...wf('- run: |\n    echo "NEXT_PUBLIC_API_URL=${{ secrets.NEXT_PUBLIC_API_URL }}" >> .env\n    echo "PORT=3000" >> .env\n- uses: docker/build-push-action@v6') }, []],
    ['.env of another job', { ...APP, ...wf('- run: echo "DATABASE_URL=${{ secrets.TEST_DATABASE_URL }}" > .env\n- run: npm test', '  image:\n    steps:\n      - uses: docker/build-push-action@v6\n') }, []],
    ['.env that is written on the server', { ...APP, ...wf('- uses: docker/build-push-action@v6\n- uses: appleboy/ssh-action@v1\n  with:\n    script: |\n      echo "API_KEY=${{ secrets.API_KEY }}" > .env\n      docker compose up -d') }, []],
    ['.env of a pipeline, kept out of the image', { ...APP, '.dockerignore': '.env\n', ...wf('- run: echo "API_KEY=${{ secrets.API_KEY }}" > .env\n- uses: docker/build-push-action@v6') }, []],
    ['.env for the other app of the repository', { 'web/.env.example': 'X=\n', 'api/Dockerfile': 'FROM node:20\nCOPY . .\n', 'api/index.js': '', ...wf('- run: echo "API_KEY=${{ secrets.API_KEY }}" > web/.env\n- run: docker build -t api ./api && docker push api') }, []],
    ['a literal key that hardcoded-secret reports', { 'compose.yml': `services:\n  web:\n    build:\n      context: .\n      args:\n        API_KEY: "${KEY}"\n        AWS_SECRET_ACCESS_KEY: ${'AKIA' + 'Q3ZT7PLM2XK8RN4D'}\n` }, []],
    [
      'pipelines that need a privileged helper for one step',
      {
        Dockerfile: 'FROM node:20\n',
        'scripts/release.sh': 'docker run --privileged --rm tonistiigi/binfmt --install all\ndocker run --rm --privileged multiarch/qemu-user-static --reset -p yes\ndocker buildx build -t ghcr.io/acme/shop --push .\ndocker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy image ghcr.io/acme/shop\ndocker run --rm -v /var/run/docker.sock:/var/run/docker.sock wagoodman/dive ghcr.io/acme/shop\n',
      },
      [],
    ],
    ['docker run without special rights', { Dockerfile: 'FROM node:20\n', 'deploy.sh': 'docker build -t acme/shop .\ndocker run -d --name redis -v /:/x redis:7\ndocker run -d --name shop --cap-add NET_ADMIN -v /etc/letsencrypt:/etc/letsencrypt -v $(pwd)/data:/data -v shop:/var/lib/shop acme/shop\ndocker run --rm --privileged acme/shop npm test\ndocker run -d --name traefik -v /var/run/docker.sock:/var/run/docker.sock traefik:v3\n' }, []],
    ['a smoke test in the pipeline', { Dockerfile: 'FROM node:20\n', ...wf('- run: docker build -t acme/shop .\n- run: docker run -d --privileged --name shop acme/shop') }, []],
    [
      'an ordinary helm chart and task definition',
      {
        'chart/Chart.yaml': 'apiVersion: v2\nname: web\nversion: 0.1.0\n',
        'chart/values.yaml': 'replicaCount: 1\nimage:\n  repository: acme/web\nsecurityContext: {}\n  # privileged: true\nvolumes: []\ntraefik:\n  securityContext:\n    privileged: true\n',
        'task-definition.json': '{ "family": "api", "requiresCompatibilities": ["EC2"], "containerDefinitions": [{ "name": "api", "image": "acme/api", "privileged": false, "linuxParameters": { "capabilities": { "add": ["SYS_PTRACE"] } } }, { "name": "datadog-agent", "image": "datadog/agent", "mountPoints": [{ "sourceVolume": "sock", "containerPath": "/var/run/docker.sock" }] }], "volumes": [{ "name": "sock", "host": { "sourcePath": "/var/run/docker.sock" } }] }',
      },
      [],
    ],
    ['charts and task definitions of others', { 'charts/web/charts/redis/Chart.yaml': 'name: redis\n', 'charts/web/charts/redis/values.yaml': 'securityContext:\n  privileged: true\n', 'deploy/traefik/Chart.yaml': 'name: traefik\n', 'deploy/traefik/values.yaml': 'securityContext:\n  privileged: true\n', 'infra/task.json': '{ "family": "api", "requiresCompatibilities": ["FARGATE"], "containerDefinitions": [{ "name": "api", "image": "api", "privileged": true }] }' }, []],
    ['a daemon with certificates, and one on the own computer', { 'a/daemon.json': '{ "hosts": ["tcp://0.0.0.0:2376"], "tlsverify": true }\n', 'b/daemon.json': '{ "hosts": ["tcp://127.0.0.1:2375", "unix:///var/run/docker.sock"] }\n', 'c/docker.service': '# dockerd -H tcp://0.0.0.0:2375\nExecStart=/usr/bin/dockerd -H fd://\n' }, []],
    ['development compose files', { Dockerfile: 'FROM node:20\n', 'docker-compose.dev.yml': 'services:\n  api:\n    build: .\n    privileged: true\n', 'docker-compose.local.yml': 'services:\n  api:\n    build: .\n    privileged: true\n', 'docker-compose.override.yml': 'services:\n  api:\n    build: .\n    privileged: true\n' }, []],
  ]));

describe('both rules: holes in less common places', () =>
  both([
    ['names with "search" in them, and Laravel', { Dockerfile: `FROM php:8.3\nARG ELASTICSEARCH_PASSWORD\nARG MEILISEARCH_MASTER_KEY\nENV APP_KEY=base64:${KEY}${KEY}aa=\n` }, ['S Dockerfile:2', 'S Dockerfile:3', 'S Dockerfile:4']],
    ['a login written with a space instead of a sign', { Dockerfile: `FROM node:20\nRUN npm config set //registry.npmjs.org/:_authToken npm_${KEY}${KEY}\nRUN aws configure set aws_secret_access_key ${KEY}${KEY}\nRUN curl -H "X-API-Key: ${KEY}" https://x.com/a.tgz\nRUN curl -fsSL -H "Authorization: token ${KEY}x" https://x.com/b.tgz\n` }, ['S Dockerfile:2', 'S Dockerfile:3', 'S Dockerfile:4', 'S Dockerfile:5']],
    ['a key in the start command', { Dockerfile: `FROM node:20\nCMD ["node", "server.js", "--api-key", "${KEY}"]\n`, 'b/Dockerfile': `FROM node:20\nENTRYPOINT ADMIN_PASSWORD=${PW} node server.js\n` }, ['S Dockerfile:2', 'S b/Dockerfile:2']],
    ['a key in a heredoc', { Dockerfile: `FROM node:20\nRUN <<EOF\nset -e\nexport ADMIN_PASSWORD=${PW}\nnpm run build\nEOF\nCOPY <<EOF /root/.npmrc\n//registry.npmjs.org/:_authToken=npm_${KEY}\nEOF\nARG STRIPE_SECRET_KEY\n` }, ['S Dockerfile:4', 'S Dockerfile:8', 'S Dockerfile:10']],
    [
      'a target that is not the last stage',
      {
        Dockerfile: 'FROM node:20 AS base\nFROM base AS production\nARG NPM_TOKEN\nRUN npm ci\nFROM base AS test\nRUN npm test\n',
        '.github/workflows/d.yml': 'on: push\njobs:\n  b:\n    steps:\n      - uses: docker/build-push-action@v6\n        with:\n          push: true\n          target: production\n          build-args: NPM_TOKEN=${{ secrets.NPM_TOKEN }}\n',
      },
      ['S Dockerfile:3'],
    ],
    ['a login that the build stage writes into a folder of the image', { Dockerfile: 'FROM node:20 AS build\nARG NPM_TOKEN\nARG DATABASE_URL\nWORKDIR /app\nRUN echo "//registry.npmjs.org/:_authToken=${NPM_TOKEN}" > .npmrc && npm ci\nRUN echo "DATABASE_URL=$DATABASE_URL" >> /app/.env\nFROM node:20\nCOPY --from=build /app ./\n' }, ['S Dockerfile:5', 'S Dockerfile:6']],
    ['Azure pipelines', { 'azure-pipelines.yml': "steps:\n- task: Docker@2\n  inputs:\n    command: build\n    repository: shop\n    arguments: '--build-arg NPM_TOKEN=$(NPM_TOKEN) --build-arg V=1'\n" }, ['S azure-pipelines.yml:6']],
    ['CircleCI orb', { '.circleci/config.yml': 'version: 2.1\nworkflows:\n  b:\n    jobs:\n      - aws-ecr/build_and_push_image:\n          repo: shop\n          extra_build_args: --build-arg DATABASE_URL=$DATABASE_URL\n' }, ['S .circleci/config.yml:7']],
    ['bake action', { '.github/workflows/d.yml': 'on: push\njobs:\n  b:\n    steps:\n      - uses: docker/bake-action@v5\n        with:\n          push: true\n          set: |\n            *.platform=linux/amd64\n            web.args.NPM_TOKEN=${{ secrets.NPM_TOKEN }}\n' }, ['S .github/workflows/d.yml:10']],
    ['GoReleaser', { '.goreleaser.yaml': 'dockers:\n  - image_templates: ["acme/shop:latest"]\n    build_flag_templates:\n      - "--build-arg=LICENSE_SECRET={{ .Env.LICENSE_SECRET }}"\n' }, ['S .goreleaser.yaml:4']],
    ['Pulumi', { 'index.ts': "import * as docker from '@pulumi/docker';\nconst image = new docker.Image('web', {\n  build: {\n    context: '.',\n    args: {\n      NPM_TOKEN: process.env.NPM_TOKEN!,\n    },\n  },\n  imageName: 'acme/web',\n});\n" }, ['S index.ts:6']],
    ['a build started from code', { 'scripts/deploy.ts': "import { spawnSync, execSync } from 'node:child_process';\nspawnSync('docker', ['build', '--build-arg', `SENTRY_AUTH_TOKEN=${process.env.SENTRY_AUTH_TOKEN}`, '.']);\n", 'scripts/ship.py': 'import subprocess\nsubprocess.run(["docker", "build", "--build-arg", f"NPM_TOKEN={token}", "."])\n' }, ['S scripts/deploy.ts:2', 'S scripts/ship.py:2']],
    ['Ansible and a kaniko job', { 'deploy/play.yml': '- hosts: web\n  tasks:\n    - community.docker.docker_image:\n        name: shop\n        source: build\n        build:\n          path: .\n          args:\n            DB_PASSWORD: "{{ db_password }}"\n', 'ci/kaniko.yaml': 'apiVersion: batch/v1\nkind: Job\nmetadata: { name: image }\nspec:\n  template:\n    spec:\n      containers:\n        - name: kaniko\n          image: gcr.io/kaniko-project/executor\n          args: ["--build-arg=NPM_TOKEN=$(NPM_TOKEN)"]\n' }, ['S ci/kaniko.yaml:10', 'S deploy/play.yml:9']],
    ['.npmrc that the pipeline writes first', { Dockerfile: 'FROM node:20\nWORKDIR /app\nCOPY package.json .npmrc ./\nRUN npm ci && rm .npmrc\n', 'package.json': '{"name":"x"}', '.github/workflows/d.yml': 'on: push\njobs:\n  b:\n    steps:\n      - run: echo "//registry.npmjs.org/:_authToken=${{ secrets.NPM_TOKEN }}" > .npmrc\n      - run: docker build -t acme/x . && docker push acme/x\n' }, ['S Dockerfile:3']],
    ['.env that the pipeline writes first', { Dockerfile: 'FROM node:20\nWORKDIR /app\nCOPY . .\nRUN npm ci\n', 'package.json': '{"name":"x"}', '.github/workflows/d.yml': 'on: push\njobs:\n  b:\n    steps:\n      - run: echo "STRIPE_SECRET_KEY=${{ secrets.STRIPE_SECRET_KEY }}" >> .env\n      - uses: docker/build-push-action@v6\n        with:\n          context: .\n          push: true\n' }, ['S Dockerfile:3']],
    ['a whole .env file from one secret', { ...APP, ...wf('- run: |\n    cat > .env <<EOF\n    ${{ secrets.ENV_FILE }}\n    EOF\n- run: docker build -t acme/x . && docker push acme/x') }, ['S Dockerfile:3']],
    ['.env.production in the folder of the app', { 'api/Dockerfile': 'FROM node:20\nCOPY . .\n', 'api/index.js': '', ...wf('- run: echo "API_KEY=${{ secrets.API_KEY }}" > ./api/.env.production\n- run: docker build -t api ./api && docker push api'), 'compose.yml': 'services:\n  api:\n    build: ./api\n' }, ['S api/Dockerfile:2']],
    ['a folder of secrets that git ignores', { Dockerfile: 'FROM node:20\nWORKDIR /app\nCOPY secrets/ ./secrets/\nCOPY src ./src\n', '.gitignore': 'secrets/\n', 'src/a.js': 'x\n' }, ['S Dockerfile:3']],
    [
      'the image that CI builds, started with the socket on the server',
      {
        Dockerfile: 'FROM node:20\n',
        '.github/workflows/d.yml': 'on: push\njobs:\n  b:\n    steps:\n      - uses: docker/build-push-action@v6\n        with:\n          push: true\n          tags: ghcr.io/acme/shop:latest,ghcr.io/acme/shop:${{ github.sha }}\n',
        'compose.prod.yml': 'services:\n  web:\n    image: ghcr.io/acme/shop:${TAG}\n    volumes:\n      - /var/run/docker.sock:/var/run/docker.sock\n',
      },
      ['H compose.prod.yml:5'],
    ],
    ['registry from a variable', { Dockerfile: 'FROM node:20\n', ...wf('- uses: docker/build-push-action@v6\n  with:\n    tags: ${{ env.REGISTRY }}/shop:${{ github.sha }}'), 'docker-compose.prod.yml': 'services:\n  web:\n    image: ${REGISTRY}/shop:${TAG:-latest}\n    privileged: true\n' }, ['H docker-compose.prod.yml:4']],
    ['docker run in a deploy script', { Dockerfile: 'FROM node:20\n', 'deploy.sh': 'docker build -t acme/shop .\ndocker stop shop\ndocker run -d --restart always --name shop \\\n  -v /var/run/docker.sock:/var/run/docker.sock -p 80:3000 acme/shop\n', 'deploy2.sh': 'docker run -d --privileged --name shop2 acme/shop:latest\n', 'deploy3.sh': 'docker run -d -v /:/host acme/shop\n' }, ['H deploy.sh:3', 'H deploy2.sh:1', 'H deploy3.sh:1']],
    ['started over SSH', { Dockerfile: 'FROM node:20\n', ...wf('- uses: docker/build-push-action@v6\n  with:\n    push: true\n    tags: ghcr.io/${{ github.repository }}:latest\n- uses: appleboy/ssh-action@v1\n  with:\n    script: |\n      docker pull ghcr.io/${{ github.repository }}:latest\n      docker run -d --name shop -v /var/run/docker.sock:/var/run/docker.sock ghcr.io/${{ github.repository }}:latest') }, ['H .github/workflows/d.yml:14']],
    ['task definition of ECS in a file of its own', { 'task-definition.json': '{\n  "family": "api",\n  "requiresCompatibilities": ["EC2"],\n  "containerDefinitions": [\n    {\n      "name": "api",\n      "image": "1234.dkr.ecr.eu-west-1.amazonaws.com/api:latest",\n      "privileged": true\n    }\n  ]\n}\n' }, ['H task-definition.json:8']],
    ['values of a helm chart', { 'chart/Chart.yaml': 'apiVersion: v2\nname: web\nversion: 0.1.0\n', 'chart/values.yaml': 'replicaCount: 1\nimage:\n  repository: acme/web\nsecurityContext:\n  privileged: true\n', 'chart2/Chart.yaml': 'apiVersion: v2\nname: api\nversion: 0.1.0\n', 'chart2/values.yaml': 'image:\n  repository: acme/api\nvolumes:\n  - name: sock\n    hostPath:\n      path: /var/run/docker.sock\n' }, ['H chart/values.yaml:5', 'H chart2/values.yaml:6']],
    ['Docker daemon settings', { 'server/daemon.json': '{\n  "hosts": ["unix:///var/run/docker.sock", "tcp://0.0.0.0:2375"]\n}\n', 'server/docker.service.d/override.conf': '[Service]\nExecStart=\nExecStart=/usr/bin/dockerd -H fd:// -H tcp://0.0.0.0:2375\n' }, ['H server/daemon.json:2', 'H server/docker.service.d/override.conf:3']],
    ['workloads of other kinds', { 'k8s/r.yaml': 'apiVersion: argoproj.io/v1alpha1\nkind: Rollout\nmetadata:\n  name: shop\nspec:\n  template:\n    spec:\n      hostPID: true\n      containers:\n        - name: shop\n          image: acme/shop\n          securityContext: { privileged: true }\n---\napiVersion: v1\nkind: List\nitems:\n  - apiVersion: apps/v1\n    kind: ReplicaSet\n    metadata: { name: api }\n    spec:\n      template:\n        spec:\n          containers: [{ name: api, image: acme/api }]\n          volumes:\n            - name: root\n              hostPath: { path: / }\n' }, ['H k8s/r.yaml:12', 'H k8s/r.yaml:26']],
    ['anchors and long spellings in compose', { 'docker-compose.yml': 'x-app: &app\n  build: .\n  privileged: true\nservices:\n  web:\n    <<: *app\n    ports: ["3000:3000"]\n  worker:\n    build: { context: . }\n    volumes:\n      - type: bind\n        source: /var/run/docker.sock\n        target: /var/run/docker.sock\n        read_only: true\n  jobs:\n    build: .\n    volumes:\n      - "${DOCKER_SOCK:-/var/run/docker.sock}:/var/run/docker.sock"\n  sync:\n    build: .\n    pid: "host"\n' }, ['H docker-compose.yml:3', 'H docker-compose.yml:12', 'H docker-compose.yml:18', 'H docker-compose.yml:21']],
    ['a project that manages containers gets one note', { Dockerfile: 'FROM node:20\nRUN apk add docker-cli\n', 'compose.yml': 'services:\n  api:\n    build: .\n    volumes: ["/var/run/docker.sock:/var/run/docker.sock"]\n  worker:\n    build: .\n    volumes: ["/var/run/docker.sock:/var/run/docker.sock"]\n' }, ['H compose.yml:4']],
  ]));

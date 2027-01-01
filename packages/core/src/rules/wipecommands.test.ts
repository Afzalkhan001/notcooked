// Pipelines, start commands and releases that empty the database, by a command or by a script of the project. Part of data-wipe.
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, findings } from '../test-helpers.js';

afterAll(cleanupProjects);

const at = async (files: Record<string, string>) => (await findings(files, ['data-wipe'])).map((f) => `${f.file}:${f.line} ${f.severity}`).sort();
/** A deploy of the live app. The command stands on line 8. */
const deploy = (run: string, job = 'environment: production') => ({ '.github/workflows/deploy.yml': `on:\n  push:\n    branches: [main]\njobs:\n  ship:\n    ${job}\n    steps:\n      - run: ${run}\n` });
const HIT = ['.github/workflows/deploy.yml:8 critical'];

describe('data-wipe: commands that take every migration back', () => {
  it('finds them in a deploy of the live app', async () => {
    for (const bad of ['flask --app shop db downgrade base && flask db upgrade', 'python manage.py migrate shop zero && python manage.py migrate', 'npx knex migrate:rollback --all && npx knex migrate:latest', 'bundle exec rails db:migrate VERSION=0', 'dotnet ef database drop --force', 'npx sequelize-cli db:migrate:undo:all', 'psql "$URL" -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public"', 'migrate -path db/migrations -database "$URL" down -all']) expect([bad, await at(deploy(bad))]).toEqual([bad, HIT]);
    for (const fine of ['alembic upgrade head', 'alembic downgrade -1', 'python manage.py migrate', 'npx knex migrate:rollback', 'rails db:migrate', 'dotnet ef database update', 'flask db stamp base']) expect([fine, await at(deploy(fine))]).toEqual([fine, []]);
  });

  it('finds them in start commands and releases', async () => {
    expect(await at({ Procfile: 'release: alembic downgrade base && alembic upgrade head\nweb: gunicorn app:app\n' })).toEqual(['Procfile:1 critical']);
    expect(await at({ Dockerfile: 'FROM node:22\nCOPY . .\nCMD ["npx", "prisma", "migrate", "reset", "--force"]\n' })).toEqual(['Dockerfile:3 critical']);
  });

  it('reads commands that are given as a list in a release script', async () => {
    const release = (args: string) => at({ 'scripts/release.mjs': `import { execFileSync } from 'node:child_process';\nexecFileSync('npx', [${args}]);\n` });
    expect(await release("'prisma', 'migrate', 'reset', '--force'")).toEqual(['scripts/release.mjs:2 critical']);
    expect(await release("'prisma', 'migrate', 'deploy'")).toEqual([]);
    expect(await at({ 'scripts/release.py': 'import subprocess\nsubprocess.run(["alembic", "-c", "db.ini", "downgrade", "base"], check=True)\n' })).toEqual(['scripts/release.py:2 critical']);
  });

  it('tells the jobs of GitLab apart', async () => {
    const both = (command: string) => at({ '.gitlab-ci.yml': `migrations:\n  stage: test\n  services:\n    - mysql:8\n  script:\n    - php artisan migrate:fresh --seed\n\nship:\n  stage: deploy\n  environment:\n    name: production\n  script:\n    - ${command}\n` });
    expect(await both('php artisan migrate:fresh --force --seed')).toEqual(['.gitlab-ci.yml:13 critical']);
    expect(await both('php artisan migrate --force')).toEqual([]);
  });

  it('finds them where containers of the live app are described', async () => {
    const compose = (command: string) => `services:\n  api:\n    image: shop\n    command: ${command}\n  db:\n    image: postgres:16\n`;
    const wipe = 'sh -c "flask db downgrade base && flask db upgrade && gunicorn shop:app"';
    expect(await at({ 'docker-compose.prod.yml': compose(wipe) })).toEqual(['docker-compose.prod.yml:4 critical']);
    expect(await at({ 'deploy/compose.production.yaml': compose('["sh", "-c", "npx prisma db push --accept-data-loss && node ."]') })).toEqual(['deploy/compose.production.yaml:4 critical']);
    // On the computer of a developer this is how it should be.
    expect(await at({ 'docker-compose.yml': compose(wipe) })).toEqual([]);
    const job = (space: string) => `apiVersion: batch/v1\nkind: Job\nmetadata:\n  name: migrate\n  namespace: ${space}\nspec:\n  template:\n    spec:\n      containers:\n        - name: migrate\n          image: shop\n          command: ["rails", "db:schema:load"]\n`;
    expect(await at({ 'k8s/migrate.yaml': job('shop') })).toEqual(['k8s/migrate.yaml:12 critical']);
    expect(await at({ 'k8s/migrate.yaml': job('shop-staging') })).toEqual([]);
    expect(await at({ 'k8s/overlays/dev/migrate.yaml': job('shop') })).toEqual([]);
    expect(await at({ 'k8s/migrate.yaml': job('shop').replace('db:schema:load', 'db:migrate') })).toEqual([]);
  });

  it('accepts databases that exist only for this run or for a try-out', async () => {
    const wipe = 'alembic downgrade base && alembic upgrade head';
    expect(await at(deploy(wipe, 'services: { db: { image: postgres } }'))).toEqual([]);
    expect(await at(deploy(wipe, 'environment: staging'))).toEqual([]);
    expect(await at(deploy(wipe, 'env: { DATABASE_URL: "postgres://ci:ci@localhost/ci" }'))).toEqual([]);
    expect(await at(deploy(wipe, 'env: { DATABASE_URL: "${{ secrets.TEST_DATABASE_URL }}" }'))).toEqual([]);
    expect(await at({ 'Dockerfile.dev': 'FROM node:22\nCMD ["sh", "-c", "npx prisma migrate reset --force && npm run dev"]\n' })).toEqual([]);
    expect(await at({ 'scripts/start-local.sh': '#!/bin/sh\nnpx prisma migrate reset --force\nnpm run dev\n' })).toEqual([]);
    // The tests have a database of their own; the deploy next to them has the real one.
    const both = (run: string) => at({ '.github/workflows/main.yml': `on: push\njobs:\n  test:\n    services:\n      db:\n        image: postgres:16\n    steps:\n      - run: npx prisma migrate reset --force\n  ship:\n    environment: production\n    env:\n      DATABASE_URL: \${{ secrets.DATABASE_URL }}\n    steps:\n      - run: ${run}\n` });
    expect(await both('npx prisma migrate deploy')).toEqual([]);
    expect(await both('npx prisma migrate reset --force')).toEqual(['.github/workflows/main.yml:14 critical']);
  });
});

it('never shows a password from the command', async () => {
  // notcooked-ignore hardcoded-secret: a made-up password, to see that no message repeats it
  for (const command of ['mongosh mongodb://shop:hunter2@db.internal/shop --eval="db.dropDatabase()"', 'mysql -u root -phunter2 -e "DROP DATABASE shop"', 'migrate -database postgres://shop:hunter2@db/shop drop -f', 'mysql --password hunter2 -e "DROP DATABASE shop"']) {
    const found = await findings({ Procfile: `release: ${command}\n`, 'scripts/release.mjs': `import { execSync } from 'node:child_process';\nexecSync('${command}');\n` }, ['data-wipe']);
    expect([command, found.length, found.some((f) => f.message.includes('hunter2'))]).toEqual([command, 2, false]);
  }
});

describe('data-wipe: pipelines that are meant to do it', () => {
  const RESET = 'npx prisma migrate reset --force';
  const pipeline = (file: string, on: string, head: string, step: string) => at({ [`.github/workflows/${file}`]: `on: ${on}\njobs:\n  ${head}\n    env:\n      DATABASE_URL: \${{ secrets.DATABASE_URL }}\n    steps:\n      - ${step}\n` });

  it('tells a deploy from tests and from something that is started by hand', async () => {
    expect(await pipeline('main.yml', 'push', 'ship:', `run: ${RESET}`)).toEqual(['.github/workflows/main.yml:7 critical']);
    expect(await pipeline('main.yml', 'push', 'e2e:', `run: ${RESET}`)).toEqual([]);
    expect(await pipeline('reset.yml', 'workflow_dispatch', 'reset:', `run: ${RESET}`)).toEqual([]);
    // Nobody who starts a deploy wants to lose the data, unless they ask for it.
    expect(await pipeline('deploy.yml', 'workflow_dispatch', 'ship:', `run: ${RESET}`)).toEqual(['.github/workflows/deploy.yml:7 critical']);
    expect(await pipeline('deploy.yml', 'workflow_dispatch', 'ship:', `if: inputs.reset\n        run: ${RESET}`)).toEqual([]);
    expect(await pipeline('deploy.yml', 'workflow_dispatch', "ship:\n    if: inputs.confirm == 'shop'", `run: ${RESET}`)).toEqual([]);
  });

  it('knows a cluster that is made for the test', async () => {
    const cluster = (first: string) => at({ '.github/workflows/build.yml': `on: push\njobs:\n  rollout:\n    steps:\n      - run: ${first}\n      - run: kubectl apply -f k8s/deployment.yaml\n      - run: kubectl exec deploy/api -- alembic downgrade base\n` });
    expect(await cluster('kind create cluster')).toEqual([]);
    expect(await cluster('aws eks update-kubeconfig --name shop')).toEqual(['.github/workflows/build.yml:7 critical']);
  });
});

describe('data-wipe: scripts of the project', () => {
  const setup = (flag = 'drop') => `import argparse\nfrom app.db import Base, engine\n\ndef rebuild():\n    Base.metadata.drop_all(engine)\n\ndef main():\n    parser = argparse.ArgumentParser()\n    parser.add_argument("--${flag}", action="store_true")\n    args = parser.parse_args()\n    if args.${flag}:\n        rebuild()\n    Base.metadata.create_all(engine)\n\nif __name__ == "__main__":\n    main()\n`;

  it('follows a flag into a Python module', async () => {
    const run = (command: string) => at({ ...deploy(command), 'app/setup_db.py': setup() });
    expect(await run('docker run --rm "$IMAGE" python -m app.setup_db --drop')).toEqual(HIT);
    expect(await run('docker run --rm "$IMAGE" python -m app.setup_db')).toEqual([]);
    expect(await run('python app/setup_db.py --verbose')).toEqual([]);
    const careful = { 'app/rebuild.py': setup().replace('if args.drop:\n        rebuild()', 'if args.dry_run:\n        print("nothing is changed")\n        return\n    rebuild()').replace('--drop', '--dry-run') };
    expect(await at({ ...deploy('python -m app.rebuild --dry-run'), ...careful })).toEqual([]);
    expect(await at({ ...deploy('python -m app.rebuild'), ...careful })).toEqual(HIT);
    expect(await at({ ...deploy('python -m app.setup_db --drop', 'services: { db: { image: postgres } }'), 'app/setup_db.py': setup() })).toEqual([]);
  });

  it('follows npm scripts, options with other names and early returns', async () => {
    const script = (body: string) => ({ 'server/tools/prepare.mjs': `import { sequelize } from '../db.mjs';\n${body}\n`, 'server/db.mjs': 'export const sequelize = connect();\n' });
    const start = (command: string, body: string) => at({ 'package.json': `{\n  "scripts": {\n    "db:prepare": "node server/tools/prepare.mjs",\n    "start": "${command}"\n  }\n}\n`, ...script(body) });
    const option = "const startOver = process.argv.includes('--clean-start');\nasync function prepare() {\n  if (startOver) {\n    await sequelize.query('DROP TABLE IF EXISTS orders');\n  }\n  await sequelize.sync();\n}\nawait prepare();";
    expect(await start('npm run db:prepare -- --clean-start && node .', option)).toEqual(['package.json:4 critical']);
    expect(await start('npm run db:prepare && node .', option)).toEqual([]);
    const early = "if (!process.argv.includes('--clean-start')) process.exit(0);\nawait sequelize.sync({ force: true });";
    expect(await start('npm run db:prepare -- --clean-start && node .', early)).toEqual(['package.json:4 critical']);
    expect(await start('npm run db:prepare && node .', early)).toEqual([]);
    const keep = "if (!process.argv.includes('--keep')) console.log('fresh');\nif (process.argv.includes('--keep')) await sequelize.sync();\nelse await sequelize.sync({ force: true });";
    expect(await start('npm run db:prepare -- --keep && node .', keep)).toEqual([]);
  });

  it('finds scripts that empty the tables without any flag', async () => {
    const image = (body: string) => at({ Dockerfile: 'FROM node:22\nCOPY . .\nCMD ["sh", "-c", "node dist/db/fill.js && node dist/server.js"]\n', 'src/db/fill.ts': `import { db } from './client';\n\nasync function main() {\n${body}\n}\n\nmain();\n`, 'src/server.ts': 'app.listen(3000);\n' });
    expect(await image('  await db.user.deleteMany();\n  await db.user.create({ data: first });')).toEqual(['Dockerfile:3 critical']);
    for (const fine of ['  await db.user.upsert(first);', "  if (process.env.NODE_ENV === 'production') return;\n  await db.user.deleteMany();", '  await db.session.deleteMany();', '  if (await db.user.count()) return;\n  await db.user.deleteMany();']) expect([fine, await image(fine)]).toEqual([fine, []]);
    expect(await at({ Procfile: 'release: psql $DATABASE_URL -f db/schema.sql\n', 'db/schema.sql': 'DROP TABLE IF EXISTS users;\nCREATE TABLE users (id int);\n' })).toEqual(['Procfile:1 critical']);
    expect(await at({ Procfile: 'release: psql $DATABASE_URL -f db/schema.sql\n', 'db/schema.sql': 'DROP TABLE IF EXISTS old_users;\nCREATE TABLE IF NOT EXISTS users (id int);\n' })).toEqual([]);
  });

  it('reports one wipe once, where it stands', async () => {
    expect(await at({ Dockerfile: 'FROM python:3.13\nCOPY . .\nENTRYPOINT ["./entrypoint.sh"]\n', 'entrypoint.sh': '#!/bin/sh\npython manage.py flush --noinput\nexec gunicorn shop.wsgi\n' })).toEqual(['entrypoint.sh:2 critical']);
    expect(await at({ 'package.json': '{\n  "scripts": {\n    "release": "node scripts/release.mjs"\n  }\n}\n', 'scripts/release.mjs': "import { execSync } from 'node:child_process';\nexecSync('npx prisma migrate reset --force');\n" })).toEqual(['scripts/release.mjs:2 critical']);
    expect(await at({ Dockerfile: 'FROM node:22\nCOPY . .\nCMD ["sh", "ops/first.sh"]\n', 'ops/first.sh': '#!/bin/sh\nnpx prisma migrate reset --force\nexec node .\n' })).toEqual(['Dockerfile:3 critical']);
  });
  it('knows commands of Django and switches in the environment', async () => {
    const command = { 'shop/management/commands/load_menu.py': 'from django.core.management.base import BaseCommand\nfrom shop.models import Dish\n\nclass Command(BaseCommand):\n    def add_arguments(self, parser):\n        parser.add_argument("--replace", action="store_true")\n\n    def handle(self, *args, **options):\n        if options["replace"]:\n            Dish.objects.all().delete()\n        load()\n' };
    expect(await at({ ...deploy('python manage.py load_menu --replace'), ...command })).toEqual(HIT);
    expect(await at({ ...deploy('python manage.py load_menu'), ...command })).toEqual([]);
    const env = { 'tools/init.js': "const { pool } = require('../db');\nif (process.env.RESET_DB === 'true') pool.query('DROP SCHEMA public CASCADE');\n" };
    expect(await at({ ...deploy('RESET_DB=true node tools/init.js'), ...env })).toEqual(HIT);
    expect(await at({ ...deploy('node tools/init.js'), ...env })).toEqual([]);
  });
});

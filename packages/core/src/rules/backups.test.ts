// Backups that are gone before the new one is there, and restores that end up in the live database. Part of data-wipe.
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, findings } from '../test-helpers.js';

afterAll(cleanupProjects);

const at = async (files: Record<string, string>) => (await findings(files, ['data-wipe'])).map((f) => `${f.file}:${f.line} ${f.severity}`).sort();
const sh = (...lines: string[]) => at({ 'ops/nightly.sh': ['#!/bin/bash', 'set -euo pipefail', ...lines, ''].join('\n') });

describe('data-wipe: backups', () => {
  it('finds scripts that delete every old copy before the new one is made', async () => {
    expect(await sh('gsutil -m rm -r "gs://shop-dumps/daily/**"', 'mysqldump shop | gzip > /tmp/shop.sql.gz', 'gsutil cp /tmp/shop.sql.gz "gs://shop-dumps/daily/$(date +%F).sql.gz"')).toEqual(['ops/nightly.sh:3 high']);
    expect(await sh('DIR=/var/backups/mongo', 'rm -rf "${DIR:?}"/*', 'mongodump --archive="$DIR/$(date +%F).archive"')).toEqual(['ops/nightly.sh:4 high']);
    expect(await sh('cd /var/backups', 'rm -f *.dump', 'pg_dump -Fc "$DATABASE_URL" > "shop-$(date +%F).dump"')).toEqual(['ops/nightly.sh:4 high']);
    expect(await sh('find /backups -name "*.dump" -delete', 'pg_dump -Fc -f "/backups/$(date +%s).dump" "$DATABASE_URL"')).toEqual(['ops/nightly.sh:3 high']);
    // The place stands in a variable.
    expect(await sh('store="gs://$PROJECT-dumps/daily"', 'gcloud storage rm --recursive "$store/"', 'mysqldump shop > "$TMP/shop.sql"', 'gcloud storage cp "$TMP/shop.sql" "$store/$(date +%F).sql"')).toEqual(['ops/nightly.sh:4 high']);
    expect(await sh('REMOTE=b2:shop/dumps', 'rclone delete "$REMOTE"', 'mongodump --archive | rclone rcat "$REMOTE/$(date +%F)"')).toEqual(['ops/nightly.sh:4 high']);
    expect(await sh('FILE="$DIR/shop-$(date +%F).sql.gz"', 'rm -f "$DIR"/*.sql.gz', 'pg_dump shop | gzip > "$FILE"')).toEqual(['ops/nightly.sh:4 high']);
    // The order in which the functions are called counts, not the one in which they are written.
    expect(await sh('dump() {', '  pg_dump -Fc "$DATABASE_URL" > "$DIR/$(date +%F).dump"', '}', 'clean() {', '  rm -f "$DIR"/*.dump', '}', 'clean', 'dump')).toEqual(['ops/nightly.sh:7 high']);
    expect(await at({ 'package.json': '{\n  "scripts": {\n    "backup": "rm -rf backups/* && pg_dump $DATABASE_URL > backups/db.sql"\n  }\n}\n' })).toEqual(['package.json:3 high']);
    expect(await at({ '.github/workflows/backup.yml': 'on:\n  schedule:\n    - cron: "0 3 * * *"\njobs:\n  dump:\n    steps:\n      - run: rclone purge store:dumps/shop\n      - run: |\n          pg_dump "$URL" > db.sql\n          rclone copy db.sql store:dumps/shop\n' })).toEqual(['.github/workflows/backup.yml:7 high']);
  });

  it('finds them in Makefiles and PowerShell', async () => {
    const make = (...recipe: string[]) => at({ Makefile: `BACKUPS := /mnt/backups/shop\n\nbackup:\n${recipe.map((x) => `\t${x}\n`).join('')}\nlint:\n\truff check .\n` });
    expect(await make('rm -rf $(BACKUPS)/*', 'pg_dump -Fc "$$DATABASE_URL" -f $(BACKUPS)/shop-$$(date +%F).dump')).toEqual(['Makefile:4 high']);
    expect(await make('pg_dump -Fc "$$DATABASE_URL" -f $(BACKUPS)/shop-$$(date +%F).dump', 'find $(BACKUPS) -mtime +30 -delete')).toEqual([]);
    // Two targets are two commands of their own.
    expect(await at({ Makefile: 'clean:\n\trm -rf backups/*\n\nbackup:\n\tpg_dump shop > backups/shop.sql\n' })).toEqual([]);
    expect(await at({ 'ops/nightly.ps1': '$Folder = "D:\\Backups"\nRemove-Item -Recurse -Force "$Folder\\*"\nmysqldump shop --result-file="$Folder\\shop.sql"\n' })).toEqual(['ops/nightly.ps1:2 high']);
    expect(await at({ 'ops/nightly.ps1': '$Folder = "D:\\Backups"\nGet-ChildItem $Folder | Where-Object LastWriteTime -lt (Get-Date).AddDays(-30) | Remove-Item -Force\nmysqldump shop --result-file="$Folder\\shop.sql"\n' })).toEqual([]);
  });

  it('finds the same in Python and JavaScript', async () => {
    const py = (body: string) => at({ 'ops/backup.py': `import shutil, subprocess\nfrom pathlib import Path\n\nFOLDER = Path("/var/backups/shop")\n\ndef backup(url, name):\n${body}\n` });
    expect(await py('    shutil.rmtree(FOLDER)\n    FOLDER.mkdir()\n    subprocess.run(["pg_dump", "-f", str(FOLDER / name), url], check=True)')).toEqual(['ops/backup.py:7 high']);
    expect(await py('    subprocess.run(["pg_dump", "-f", str(FOLDER / name), url], check=True)\n    shutil.rmtree(OLD)')).toEqual([]);
    expect(await at({ 'ops/backup.mjs': "import { rmSync, mkdirSync } from 'node:fs';\nimport { execFileSync } from 'node:child_process';\nconst dir = '/var/backups/shop';\nrmSync(dir, { recursive: true, force: true });\nmkdirSync(dir);\nexecFileSync('mysqldump', ['shop', `--result-file=${dir}/shop.sql`]);\n" })).toEqual(['ops/backup.mjs:4 high']);
  });

  it('accepts old copies that go by age or afterwards, and folders that are only for work', async () => {
    const dump = 'pg_dump -Fc -f "$DIR/$(date +%F).dump" "$DATABASE_URL"';
    expect(await sh(dump, 'find "$DIR" -name "*.dump" -mtime +30 -delete')).toEqual([]);
    expect(await sh('find "$DIR" -name "*.dump" -mtime +30 -delete', dump)).toEqual([]);
    expect(await sh(dump, 'aws s3 rm "s3://old-dumps/" --recursive')).toEqual([]);
    expect(await sh('rclone delete --min-age 30d store:dumps', dump, 'rclone copy "$DIR" store:dumps')).toEqual([]);
    // Only what an earlier run left behind
    expect(await sh('rm -f "$DIR"/unfinished-*', dump)).toEqual([]);
    expect(await sh('function clean {', '  rm -f "$DIR"/*.dump', '}', dump, 'clean')).toEqual([]);
    // What counts is in the bucket. This folder only holds the file on its way there.
    expect(await sh('rm -rf "$DIR"/*', dump, 'aws s3 cp "$DIR" s3://shop-dumps/ --recursive')).toEqual([]);
    expect(await sh('aws s3 rm "s3://shop-site/" --recursive', 'aws s3 cp dist "s3://shop-site/" --recursive')).toEqual([]);
    expect(await sh('case "$1" in', '  clean)', '    rm -f "$DIR"/*.dump', '    ;;', '  dump)', `    ${dump}`, '    ;;', 'esac')).toEqual([]);
    expect(await sh('clean() {', '  rm -f "$DIR"/*.dump', '}', dump, 'if [ "$1" = all ]; then clean; fi')).toEqual([]);
  });
});

describe('data-wipe: restores', () => {
  it('finds a copy for tests that goes into the live database when a variable is missing', async () => {
    expect(await sh('TARGET="${PREVIEW_DB_URL:-$DB_URL}"', 'gunzip -c last.sql.gz | psql "$TARGET"')).toEqual(['ops/nightly.sh:3 high']);
    expect(await sh('mongorestore --drop --uri "${TEST_MONGO_URI-$MONGO_URI}" dump/')).toEqual(['ops/nightly.sh:3 high']);
    expect(await sh('mysql --host "${STAGING_DB_HOST:-db-production.internal}" shop < shop.sql')).toEqual(['ops/nightly.sh:3 high']);
    expect(await at({ 'tests/conftest.py': 'import os\nimport pytest\nfrom sqlalchemy import create_engine\nfrom app.db import Base\n\nengine = create_engine(os.getenv("TEST_DATABASE_URL") or os.environ["DATABASE_URL"])\n\n@pytest.fixture(autouse=True)\ndef clean():\n    Base.metadata.drop_all(engine)\n    Base.metadata.create_all(engine)\n' })).toEqual(['tests/conftest.py:6 high']);
    // notcooked-ignore data-wipe: the bad script is only text here, nothing runs it
    expect(await at({ 'scripts/refresh.js': "const { execSync } = require('node:child_process');\nconst target = process.env.STAGING_DB_URL || process.env.PROD_DB_URL;\nexecSync(`pg_restore --clean -d \"${target}\" latest.dump`);\n" })).toEqual(['scripts/refresh.js:2 high']);
    expect(await at({ 'scripts/fill-staging.ts': "import pg from 'pg';\nconst db = new pg.Client(process.env.STAGING_DATABASE_URL ?? process.env.DATABASE_URL);\nawait db.query('TRUNCATE users, orders CASCADE');\n" })).toEqual(['scripts/fill-staging.ts:2 high']);
  });

  it('accepts a script that stops, that only reads, or whose other choice is harmless', async () => {
    expect(await sh('pg_restore --clean --dbname "${STAGING_DATABASE_URL:?set it first}" last.dump')).toEqual([]);
    expect(await sh(': "${STAGING_DATABASE_URL:?set it first}"', 'pg_restore --clean --dbname "${STAGING_DATABASE_URL:-$DATABASE_URL}" last.dump')).toEqual([]);
    expect(await sh('psql "${STAGING_DATABASE_URL:-$DATABASE_URL}" -c "select count(*) from users"')).toEqual([]);
    expect(await sh('pg_dump "${REPLICA_DATABASE_URL:-$DATABASE_URL}" > last.sql')).toEqual([]);
    expect(await sh('psql "${DATABASE_URL:-postgres://localhost/shop}" < schema.sql')).toEqual([]);
    expect(await sh('psql "${TEST_DATABASE_URL:-postgres://localhost/shop_test}" < schema.sql')).toEqual([]);
    expect(await sh('TARGET="${STAGING_DATABASE_URL:-$DATABASE_URL}"', 'read -rp "Overwrite $TARGET? " yes', '[ "$yes" = yes ] || exit 1', 'pg_restore --clean -d "$TARGET" last.dump')).toEqual([]);
    // Somebody who restores the live database on purpose
    expect(await sh('pg_restore --clean --dbname "$DATABASE_URL" last.dump')).toEqual([]);
    expect(await at({ 'scripts/fill-staging.ts': "import pg from 'pg';\nif (!process.env.STAGING_DATABASE_URL) throw new Error('set it first');\nconst db = new pg.Client(process.env.STAGING_DATABASE_URL ?? process.env.DATABASE_URL);\nawait db.query('TRUNCATE users, orders CASCADE');\n" })).toEqual([]);
    expect(await at({ 'src/read.ts': "const db = new pg.Client(process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL);\nexport const rows = () => db.query('SELECT 1');\n" })).toEqual([]);
  });
});

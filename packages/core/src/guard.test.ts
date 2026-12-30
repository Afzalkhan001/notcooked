// The guard only reads command text here. None of these commands is ever run.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dangers, guardAnswer, sqlDanger } from './guard.js';
import { cleanupProjects, makeProject } from './test-helpers.js';

let root: string;
let clean: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });

beforeAll(() => {
  const files = {
    'package.json': JSON.stringify({ scripts: { 'db:reset': 'prisma migrate reset --force', nuke: 'npm run db:reset', test: 'vitest run' } }),
    // notcooked-ignore hardcoded-secret: a made-up address, so the guard sees a database that is not on this computer
    '.env': 'DATABASE_URL="postgresql://app:pw@db.example.com:5432/app"\n',
    '.gitignore': '.env\nnode_modules\ndist\n',
    'src/a.ts': 'export const a = 1;\n',
    'sql/clean.sql': 'begin;\ndelete from documents;\ncommit;\n',
    'sql/ok.sql': 'delete from documents where id = 4;\n',
  };
  root = makeProject(files);
  clean = makeProject(files);
  for (const dir of [root, clean]) {
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'init');
  }
  writeFileSync(path.join(root, 'src/a.ts'), 'export const a = 2;\n');
  mkdirSync(path.join(root, 'notes'));
  writeFileSync(path.join(root, 'notes/plan.md'), 'plan\n');
});
afterAll(cleanupProjects);

const why = (command: string, opts: { powershell?: boolean; dir?: string } = {}) => dangers(command, { root: opts.dir ?? root, powershell: opts.powershell }).map((d) => d.why).join(' | ');

describe('commands that wipe a database or a server', () => {
  it.each([
    'npx prisma migrate reset --force',
    'npx --yes prisma@6 migrate reset',
    './node_modules/.bin/prisma migrate reset',
    'cd app && DATABASE_URL=$PROD pnpm exec prisma db push --accept-data-loss',
    'npm run db:reset',
    'yarn nuke',
    'supabase db reset --linked',
    'php artisan migrate:fresh --env=testing',
    'docker compose exec app php artisan migrate:fresh',
    'bundle exec rails db:reset',
    'python manage.py flush --no-input',
    'poetry run alembic downgrade base',
    'terraform destroy -auto-approve',
    'terraform -chdir=infra apply -auto-approve',
    'aws s3 rm s3://uploads --recursive',
    'gcloud sql instances delete main',
    'kubectl delete pvc data-0',
    'docker volume rm app_db',
    'docker compose down -v',
    'docker system prune -af --volumes',
    'heroku pg:reset DATABASE_URL',
    'redis-cli -h cache FLUSHALL',
    'mongosh "$URL" --eval "db.dropDatabase()"',
    'psql "$DATABASE_URL" -c "DROP TABLE users"',
    'psql $DATABASE_URL -f sql/clean.sql',
    'psql $DATABASE_URL < sql/clean.sql',
    'echo "truncate orders" | psql $DATABASE_URL',
    "psql $DATABASE_URL <<'SQL'\nupdate users set role = 'admin';\nSQL",
    'docker exec -it db psql -U app -c "delete from sessions"',
    'ssh -p 22 root@host "docker volume prune -f"',
    'bash -c "npx prisma migrate reset"',
    'curl -X POST https://api.example.com/graphql -d \'{"query":"mutation { volumeDelete(volumeId: \\"x\\") }"}\'',
    'curl -X DELETE https://api.example.com/v1/projects/1',
    'yarn prisma migrate reset --force',
    'aws --profile prod s3 rm --recursive s3://uploads/',
    'npx firebase-tools firestore:delete --all-collections --force',
    `node -e "const c = new Client(url); await c.query('DROP TABLE IF EXISTS users CASCADE')"`,
    'node -e "prisma.user.deleteMany({}).then(console.log)"',
    `python3 -c "c.cursor().execute('TRUNCATE accounts')"`,
    "python - <<'PY'\nmeta.reflect(bind=engine)\nmeta.drop_all(bind=engine)\nPY",
    `python -c "import shutil, os; shutil.rmtree(os.path.expanduser('~'))"`,
    `node -e "require('fs').rmSync(require('os').homedir(), { recursive: true })"`,
    'uv run python manage.py migrate billing zero',
    'npx prisma migrate reset --force --dry-run',
    'terraform apply -destroy',
    'pulumi stack rm acme/prod --yes',
    'gh api --method DELETE /repos/acme/web',
    'git push origin --delete release/2.0',
    'cat <<EOF | docker compose exec -T db mysql -uroot\nDROP DATABASE app;\nEOF',
  ])('asks before: %s', (command) => {
    expect(why(command)).not.toBe('');
  });

  it('names the server the database is on, and never its user or password', () => {
    const text = JSON.stringify(dangers('npx prisma migrate reset', { root }));
    expect(text).toContain('on db.example.com, which is not on this computer');
    expect(text).not.toMatch(/pw|"app|on app/);
  });
});

describe('commands that lose files or work', () => {
  it('asks when uncommitted work would be lost', () => {
    expect(why('git reset --hard HEAD')).toBe('throws away the changes in 1 file that was never committed');
    expect(why('git checkout -- .')).toContain('1 file');
    expect(why('git restore .')).toContain('1 file');
    expect(why('git clean -fd')).toBe('deletes 1 file that was never committed');
    expect(why('git clean -fdx')).toContain('.env');
    expect(why('git push --force origin main')).toContain('overwrites the branch');
    expect(why('rm -rf notes')).toBe('deletes 1 file that was never committed');
    expect(why('rm -rf .git')).toContain('history');
  });

  it('stays quiet when nothing would be lost', () => {
    for (const c of ['git reset --hard HEAD', 'git checkout .', 'git clean -fd', 'rm -rf src']) expect(why(c, { dir: clean }), c).toBe('');
    expect(why('git stash && git reset --hard origin/main')).toBe('');
    expect(why('git push --force-with-lease')).toBe('');
  });

  it('recognises the project under another spelling of its path', () => {
    const link = `${root}-link`;
    symlinkSync(root, link, 'junction');
    try {
      expect(why(`rm -rf "${link}"`)).toBe('deletes this whole project');
      if (process.platform !== 'win32') return;
      const short = execFileSync('cmd', ['/d', '/c', `for %I in ("${root}") do @echo %~sI`], { encoding: 'utf8', windowsVerbatimArguments: true }).trim();
      expect(why(`Remove-Item -Recurse -Force "${short}"`, { powershell: true })).toBe('deletes this whole project');
    } finally {
      rmSync(link, { recursive: false, force: true });
    }
  });

  it('asks before deleting the project, the home folder, the disk or another folder', () => {
    for (const c of ['rm -rf /', 'rm -rf ~', 'rm -rf "$HOME"', 'rm -rf .', 'rm -rf *', 'rm -rf ..', 'rm -r --force ~/other-project', 'rm -rf "$UNSET_DIR_X"/*', 'sudo rm -rf "$UNSET_DIR_X/"', 'ssh root@host "rm -rf /var/www/site"', 'find ~/notes -name "*.md" -delete']) expect(why(c), c).not.toBe('');
    expect(why(`Remove-Item -Recurse -Force "${homedir()}"`, { powershell: true })).toBe('deletes your home folder');
    expect(why(`Get-ChildItem -Path "${homedir()}" -Recurse | Remove-Item -Force -Recurse`, { powershell: true })).toBe('deletes your home folder');
    expect(why('Remove-Item -Path ~\\other -Recurse -Force -ErrorAction SilentlyContinue', { powershell: true })).toContain('outside this project');
  });
});

describe('ordinary commands', () => {
  it.each([
    'npm test',
    'npm run test -- --reporter=dot',
    'npx prisma migrate deploy',
    'npx prisma migrate dev --name add_users',
    'supabase db push',
    'terraform plan -out plan',
    'terraform apply plan',
    'rm -rf node_modules dist .next',
    'rm -f src/a.ts',
    `rm -rf ${path.join(tmpdir(), 'x').split(path.sep).join('/')}`,
    'T=dist; rm -rf "$T"/*',
    'docker compose down',
    'docker compose exec db psql -U app -c "select count(*) from users"',
    'psql $DATABASE_URL -c "delete from sessions where expires_at < now()"',
    'psql $DATABASE_URL -f sql/ok.sql',
    'git commit -m "remove terraform destroy and rm -rf / from the docs"',
    'grep -rn "DROP TABLE" supabase/migrations',
    'echo "never run prisma migrate reset"',
    "cat > docs/warning.md <<'EOF'\nnpx prisma migrate reset\nrm -rf /\nEOF",
    'git commit -m "$(cat <<\'EOF\'\nStop using\nterraform destroy\nEOF\n)"',
    'git reset HEAD~1',
    'git checkout main',
    'git push origin main',
    'curl -X DELETE http://localhost:3000/api/items/1',
    'curl https://example.com/docs/volumes',
    'npx eslint . 2>&1 | head -20',
    'find . -name "*.log" -delete',
    'node scripts/reset-form.js',
    'npx prisma migrate reset --help',
    'terraform plan -destroy -out=destroy.tfplan',
    'aws s3 rm s3://uploads --recursive --dryrun',
    'aws rds delete-db-instance help',
    'kubectl delete namespace production --dry-run=client',
    'git push --force --dry-run origin main',
    'alembic downgrade base --sql > preview.sql',
    'yarn build',
    'node -e "console.log(process.version)"',
    `node -e "require('fs').rmSync('dist', { recursive: true, force: true })"`,
    'node -e "prisma.session.deleteMany({ where: { expired: true } })"',
    `python -c "print('DELETE FROM is a statement')"`,
    'python manage.py migrate',
  ])('says nothing about: %s', (command) => {
    expect(why(command)).toBe('');
  });

  it('says nothing about ordinary PowerShell', () => {
    for (const c of ['Remove-Item dist -Recurse -Force', 'Remove-Item "$env:TEMP\\work" -Recurse', 'Get-ChildItem src | Select-Object Name', 'Remove-Item src\\a.ts', '$x = 1; Write-Host "rm -rf /"']) expect(why(c, { powershell: true }), c).toBe('');
  });
});

it('reads SQL statement by statement', () => {
  expect(sqlDanger('select 1; drop table if exists orders cascade')).toContain('drops the table orders');
  expect(sqlDanger('delete from a where true')).toContain('every row');
  expect(sqlDanger('alter table users drop column email')).toContain('column email');
  for (const fine of ['drop table if exists tmp_import', 'update a set x = 1 where id = 2', '-- drop table users\nselect 1', 'begin; delete from a; rollback;', 'create function f() returns void as $$ begin delete from a; end $$ language plpgsql', 'update a set x = b.x from b']) expect(sqlDanger(fine), fine).toBeUndefined();
});

describe('the answer to Claude Code', () => {
  const ask = (input: object, dir = root) => guardAnswer({ cwd: dir, ...input }, dir) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } } | undefined;

  it('asks the user, for shell commands and for database tools', () => {
    const a = ask({ tool_name: 'Bash', tool_input: { command: 'npx prisma migrate reset' } });
    expect(a!.hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'ask' });
    expect(a!.hookSpecificOutput.permissionDecisionReason).toContain('cannot be undone');
    expect(ask({ tool_name: 'mcp__supabase__execute_sql', tool_input: { query: 'truncate users' } })).toBeDefined();
    expect(ask({ tool_name: 'mcp__supabase__delete_branch', tool_input: { branch_id: 'x' } })).toBeDefined();
    expect(ask({ tool_name: 'mcp__supabase__execute_sql', tool_input: { query: 'select * from users' } })).toBeUndefined();
    expect(ask({ tool_name: 'Bash', tool_input: { command: 'npm test' } })).toBeUndefined();
  });

  it('can be told to allow one command, or be switched off', () => {
    const run = { tool_name: 'Bash', tool_input: { command: 'npx prisma migrate reset --force' } };
    const allowed = makeProject({ 'notcooked.config.json': '{ "guard": { "allow": ["prisma migrate reset"] } }' });
    expect(ask(run, allowed)).toBeUndefined();
    expect(ask({ tool_name: 'Bash', tool_input: { command: 'terraform destroy' } }, allowed)).toBeDefined();
    expect(ask(run, makeProject({ 'notcooked.config.json': '{ "guard": "off" }' }))).toBeUndefined();
  });
});

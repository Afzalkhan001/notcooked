// Database passwords in saved conversations with a coding agent.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { scanProject } from '../scan.js';
import { cleanupProjects, findings, makeProject } from '../test-helpers.js';

afterAll(cleanupProjects);

// Put together here, so that this file holds nothing that looks like a real password.
const PASSWORD = 'Xk9vQ2' + 'mLpR7t';
const CHAT = '.specstory/history/2026-11-02_10-00Z-fix-orders.md';
const HOST = 'db.acme-prod.net';
const at = async (command: string, file = CHAT) => (await findings({ [file]: `# Fix orders\n\n_**Agent**_\n\n\`\`\`bash\n${command}\n\`\`\`\n` }, ['hardcoded-secret'])).map((f) => `${f.file}:${f.line} ${f.severity}`);

describe('hardcoded-secret in saved chats', () => {
  it('finds passwords in commands for another computer', async () => {
    for (const command of [`PGPASSWORD=${PASSWORD} psql -h ${HOST} -U app`, `PGPASSWORD='${PASSWORD}' pg_dump --host=${HOST} shop`, `mysql -h ${HOST} -u app -p${PASSWORD} shop`, `redis-cli -h ${HOST} -a ${PASSWORD} ping`]) expect([command, await at(command)]).toEqual([command, [`${CHAT}:6 high`]]);
    for (const command of [`psql postgres://app:${PASSWORD}@${HOST}/shop`, `psql "host=${HOST} user=app password=${PASSWORD}"`]) expect([command, await at(command)]).toEqual([command, [`${CHAT}:6 critical`]]);
    for (const file of ['.aider.chat.history.md', '.aider.input.history', 'web/.specstory/history/a.md']) expect([file, await at(`PGPASSWORD=${PASSWORD} psql -h ${HOST} -U app`, file)]).toEqual([file, [`${file}:6 high`]]);
  });

  it('accepts this computer, placeholders, and the rest of a conversation', async () => {
    for (const command of [
      `PGPASSWORD=${PASSWORD} psql -h localhost -U app`,
      `PGPASSWORD=${PASSWORD} psql -h 127.0.0.1 -U app`,
      `PGPASSWORD=${PASSWORD} psql -h db -U app`,
      `PGPASSWORD=$DB_PASSWORD psql -h ${HOST}`,
      `PGPASSWORD=<password> psql -h ${HOST}`,
      `PGPASSWORD=your-password psql -h ${HOST}`,
      `PGPASSWORD=postgres psql -h ${HOST}`,
      `docker run -e POSTGRES_PASSWORD=${PASSWORD} postgres:17`,
      `curl -u demo:${PASSWORD} https://staging.acme-prod.net/health`,
      `await login({ "password": "${PASSWORD}" }); // https://app.acme-prod.net`,
    ])
      expect([command, await at(command)]).toEqual([command, []]);
  });

  it('accepts chats that git leaves out', async () => {
    const text = `PGPASSWORD=${PASSWORD} psql -h ${HOST}\n`;
    expect(await findings({ '.gitignore': '.specstory/\n', [CHAT]: text }, ['hardcoded-secret'])).toEqual([]);
    const root = makeProject({ '.aider.chat.history.md': text });
    execFileSync('git', ['init', '-q'], { cwd: root });
    appendFileSync(path.join(root, '.git/info/exclude'), '\n.aider*\n');
    expect((await scanProject(root, { rules: ['hardcoded-secret'] })).findings).toEqual([]);
  });
});

// Python packages that are installed under another name than the one in the import.
import { afterAll, expect, it } from 'vitest';
import { cleanupProjects, findings } from '../test-helpers.js';

afterAll(cleanupProjects);

const phantom = async (manifest: Record<string, string>, ...imports: string[]): Promise<number[]> => (await findings({ ...manifest, 'app.py': `${imports.map((i) => `import ${i}`).join('\n')}\n` }, ['phantom-package'])).map((f) => f.line);

it('knows distributions that add something to the name of the module', async () => {
  expect(await phantom({ 'requirements.txt': 'argon2-cffi==25.1.0\npaho-mqtt>=2\nmysql-connector-python\n' }, 'argon2', 'paho.mqtt.client', 'mysql.connector')).toEqual([]);
  // An extension brings what it extends.
  expect(await phantom({ 'pyproject.toml': '[project]\ndependencies = ["flask-login>=0.6", "pytest-asyncio"]\n' }, 'flask', 'pytest')).toEqual([]);
  expect(await phantom({ 'requirements.txt': 'argon2-cffi\nflask-login\n' }, 'argon', 'login_manager', 'argon2_magic')).toEqual([1, 2, 3]);
});

it('knows what an extra installs', async () => {
  expect(await phantom({ 'requirements.txt': 'passlib[bcrypt]==1.7.4\npsycopg[binary,pool]\npyjwt[crypto]\n' }, 'bcrypt', 'psycopg_pool', 'cryptography')).toEqual([]);
  expect(await phantom({ 'pyproject.toml': '[project]\ndependencies = [\n  "pydantic[email]>=2",\n  "celery[redis]",\n]\n' }, 'email_validator', 'redis')).toEqual([]);
  expect(await phantom({ 'requirements.txt': 'passlib==1.7.4\npsycopg[binary]\n' }, 'bcrypt', 'psycopg_pool')).toEqual([1, 2]);
});

it('knows modules whose package is called something else entirely', async () => {
  expect(await phantom({ 'requirements.txt': 'fpdf2\nbiopython\nGDAL\npython-memcached\n' }, 'fpdf', 'Bio', 'osgeo', 'memcache')).toEqual([]);
  expect(await phantom({ 'requirements.txt': 'fpdf2\n' }, 'osgeo', 'memcache')).toEqual([1, 2]);
});

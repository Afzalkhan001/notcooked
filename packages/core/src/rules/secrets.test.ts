// What hardcoded-secret leaves alone: addresses that only refer to a password, and demo passwords that never reach a server.
// Every secret is made here at run time, so that this file holds none.
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, FAKE_AWS_KEY, findings } from '../test-helpers.js';
import { scanTextForSecrets } from './secrets.js';

afterAll(cleanupProjects);

const at = async (files: Record<string, string>) => (await findings(files, ['hardcoded-secret'])).map((f) => `${f.file}:${f.line}`).sort();

describe('the address of a database', () => {
  const url = (password: string, host = 'db.shop.io') => `${'postgres' + 'ql'}://app:${password}@${host}:5432/shop`;

  it('is a secret only with the password in it', () => {
    for (const real of ['Xk9vQ2mLpR7t', '%40Xk9vQ2mL', '$ummerRain77', 'a{b}c9Xk2', 'x%sQ2mLpR']) expect([real, scanTextForSecrets(url(real)).length]).toEqual([real, 1]);
    for (const named of ['%s', '%v', '%[2]s', '%(password)s', '{password}', '{0}', '{}', '${DB_PASSWORD}', '$DB_PASSWORD', '$(DB_PASSWORD)', '$pass', '#{password}', '%DB_PASSWORD%', '{{.Values.password}}', '<password>', ':password']) expect([named, scanTextForSecrets(url(named)).length]).toEqual([named, 0]);
  });

  it('is read in every language', async () => {
    expect(await at({ 'src/db.rs': `let url = format!("${url('{}', '{}')}", user, pass, host);\n`, 'src/Db.kt': `val url = "${url('$password', '$host')}"\n`, 'db.go': `url := fmt.Sprintf("${url('%s', '%s')}", user, pass, host)\n` })).toEqual([]);
  });

  it('is found where the host comes from elsewhere', async () => {
    const tf = (password: string) => `resource "x" "db" {\n  secret_data = format("${'mysql' + '://'}app:${password}@%s:3306/shop", aws_db_instance.a.address)\n}\n`;
    expect(await at({ 'main.tf': tf('Xk9vQ2mLpR7t') })).toEqual(['main.tf:2']);
    expect(await at({ 'main.tf': tf('%s') })).toEqual([]);
    expect(await at({ 'app/db.py': `URL = "${url('%s', '%s')}" % (user, password, host)\nOTHER = f"${url('{password}')}"\n`, 'run.sh': `export DATABASE_URL="${url('$DB_PASSWORD')}"\n` })).toEqual([]);
  });
});

describe('a demo password in a script that fills a database', () => {
  const PHRASE = ['practice', 'garden', 'lamp', '1'].join('-');
  const js = (guard: string, line = `const DEMO_PASSWORD = '${PHRASE}';`, file = 'scripts/seed.ts') => ({ [file]: `import { db } from '../src/db';\n${line}\nasync function main() {\n${guard.replace(/^/gm, '  ')}\n  await db.user.create({ data: { email: 'a@example.test', hash: await hash(DEMO_PASSWORD) } });\n}\nmain();\n` });

  it('is fine when the script refuses to run on a server', async () => {
    for (const guard of [
      "if (process.env.NODE_ENV === 'production') {\n  throw new Error('no');\n}",
      "if (process.env.NODE_ENV !== 'development' && !process.argv.includes('--force')) {\n  console.error('no');\n  process.exit(1);\n}",
      "if (!['development', 'test'].includes(process.env.NODE_ENV ?? '')) process.exit(1);",
      "const host = new URL(process.env.DATABASE_URL!).hostname;\nif (host !== 'localhost') {\n  throw new Error('no');\n}",
      "if (!process.env.DATABASE_URL?.includes('127.0.0.1')) throw new Error('no');",
      "if (\n  process.env.NODE_ENV === 'production' ||\n  process.env.CI\n) {\n  console.log('no');\n  return;\n}",
      'assertLocalDatabase(process.env.DATABASE_URL);',
    ])
      expect([guard, await at(js(guard))]).toEqual([guard, []]);
  });

  it('is fine in other languages too', async () => {
    const name = 'demo_' + 'password';
    const files: Record<string, string> = {
      'shop/management/commands/demo.py': `${name} = "${PHRASE}"\n\nclass Command(BaseCommand):\n    def handle(self, *args, **options):\n        if not settings.DEBUG:\n            raise CommandError("no")\n`,
      'scripts/fill.py': `${name} = "${PHRASE}"\n\ndef main():\n    assert os.environ["APP_ENV"] == "local", "no"\n`,
      'db/seeds.rb': `abort('no') unless Rails.env.local?\n${name} = '${PHRASE}'\n`,
      'database/seeders/DemoSeeder.php': `<?php\nclass DemoSeeder extends Seeder {\n  public function run() {\n    if (app()->environment('production')) {\n      return;\n    }\n    $${name} = '${PHRASE}';\n  }\n}\n`,
      'tools/Seed/Program.cs': `var app = builder.Build();\nif (!app.Environment.IsDevelopment())\n{\n    Console.Error.WriteLine("no");\n    return;\n}\nconst string ${name} = "${PHRASE}";\n`,
      'scripts/seed.sh': `[ "$APP_ENV" = "production" ] && exit 1\n${name}="${PHRASE}"\n`,
      'scripts/reset.sh': `if [[ "$DATABASE_URL" != *localhost* ]]; then\n  echo no\n  exit 1\nfi\n${name}="${PHRASE}"\n`,
      'tools/seed/main.go': `package main\n\nfunc main() {\n\tif os.Getenv("APP_ENV") != "development" {\n\t\tlog.Fatal("no")\n\t}\n\t${name} := "x"\n\tadd(User{Password: "${PHRASE}"})\n}\n`,
    };
    for (const [file, text] of Object.entries(files)) expect([file, await at({ [file]: text })]).toEqual([file, []]);
  });

  it('is reported when nothing keeps the script away from a server', async () => {
    for (const guard of [
      '',
      "if (process.env.NODE_ENV !== 'production') {\n  throw new Error('only for the live server');\n}",
      "if (!process.env.TEST_DATABASE_URL) {\n  throw new Error('missing');\n}",
      "if (process.env.NODE_ENV === 'production') {\n  console.log('careful');\n}",
      "if (await db.user.count()) {\n  throw new Error('not empty');\n}",
      '// TODO: throw if this is not a local database',
    ])
      expect([guard, await at(js(guard))]).toEqual([guard, ['scripts/seed.ts:2']]);
  });

  it('does not cover real keys and the code of the app', async () => {
    const guard = "if (process.env.NODE_ENV === 'production') {\n  throw new Error('no');\n}";
    expect(await at(js(guard, `const AWS = '${FAKE_AWS_KEY}';`))).toEqual(['scripts/seed.ts:2']);
    const key = ['k4h7s9d2', 'm5x8q1w3', 'z6c0v4b7'].join('');
    expect(await at(js(guard, `const api_key = '${key}';`))).toEqual(['scripts/seed.ts:2']);
    expect(await at(js(guard, `const DEMO_PASSWORD = '${PHRASE}';`, 'src/server/login.ts'))).toEqual(['src/server/login.ts:2']);
  });
});

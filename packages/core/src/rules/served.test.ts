// Private files handed out as web pages, and keys built into the website. Every case that must be found has a neighbour that must not.
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { IndexStore } from '../store.js';
import { cleanupProjects, FAKE_AWS_KEY, makeProject, placesOf } from '../test-helpers.js';
import type { Finding } from '../types.js';
import { publicSecret } from './secrets.js';
import { bundledSecrets, projectServed } from './served.js';

afterAll(cleanupProjects);

type Files = Record<string, string>;

async function graphOf(files: Files): Promise<ProjectGraph> {
  const root = makeProject(files);
  const config = loadConfig(root);
  const store = new IndexStore(root);
  try {
    await indexProject(root, { config, store });
    return new ProjectGraph(root, store.loadAll(), config);
  } finally {
    store.close();
  }
}
const served = async (files: Files) => (await projectServed.run({ graph: await graphOf(files), setting: {}, online: false })) as Finding[];
const bundled = async (files: Files) => bundledSecrets(publicSecret, await graphOf(files));

/** Runs many small projects. The key says what each one is, so a failure names it. */
async function check(run: (f: Files) => Promise<Finding[]>, cases: Record<string, [Files, string[]]>): Promise<void> {
  for (const [name, [files, places]] of Object.entries(cases)) expect([name, placesOf(await run(files))]).toEqual([name, places]);
}

const pkg = (...deps: string[]) => JSON.stringify({ dependencies: Object.fromEntries(deps.map((d) => [d, '1.0.0'])) });
const ENV = 'PAYMENT_SECRET=q8Zt2mVx71LbNcR4\nPORT=3000\n';
const PAGE = '<!doctype html><title>Shop</title><script src="app.js"></script>\n';
const DUMP = "CREATE TABLE users (id int, email text, password_hash text);\nINSERT INTO users VALUES (1, 'ana@shop.io', 'x1');\n";

/** An Express server with a route worth hiding. `serve` is on line 4. */
const express = (serve: string, extra = '') => `const express = require('express');
const path = require('path');
const app = express();
${serve}
app.post('/api/orders', async (req, res) => res.json(await save(req.body)));
${extra}app.listen(3000);
`;
const shop = (serve: string, more: Files = {}): Files => ({ 'package.json': pkg('express'), 'server.js': express(serve), 'index.html': PAGE, 'app.js': 'document.title = "Shop";\n', ...more });

describe('project-served: servers in JavaScript', () => {
  it('names the files that a stranger can download, the worst first', async () => {
    const [f, ...rest] = await served(shop('app.use(express.static(__dirname));', { 'data.db': 'SQLite format 3', 'lib/pay.js': "const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);\nmodule.exports = stripe;\n" }));
    expect(rest).toEqual([]);
    expect(f).toMatchObject({ rule: 'project-served', file: 'server.js', line: 4, severity: 'critical' });
    expect(f!.message).toContain('express.static(__dirname) puts the whole project folder on the web');
    expect(f!.message).toContain('download data.db, server.js and lib/pay.js');
    expect(f!.fix).toContain('public/');
  });

  it('says that .env has to be replaced, and that git does not know about it', async () => {
    const [f] = await served({ 'package.json': pkg('hono'), '.gitignore': '.env\n', '.env': ENV, 'index.ts': "import { Hono } from 'hono';\nimport { serveStatic } from 'hono/bun';\nconst app = new Hono();\napp.use('/*', serveStatic({ root: './' }));\nexport default app;\n" });
    expect(f).toMatchObject({ file: 'index.ts', line: 4, severity: 'critical' });
    expect(f!.message).toContain('.env is not in git');
    expect(f!.message).not.toContain('q8Zt2mVx71LbNcR4');
    expect(f!.fix).toContain('replace every key');
  });

  it('follows paths, variables and other spellings to the folder', async () => {
    const at = ['server.js:4'];
    await check(served, {
      dot: [shop("app.use(express.static('.'));"), at],
      slash: [shop("app.use('/', express.static('./'));"), at],
      cwd: [shop('app.use(express.static(process.cwd()));'), at],
      join: [shop("app.use(express.static(path.join(__dirname, 'public', '..')));"), at],
      text: [shop('app.use(express.static(`${__dirname}/`));'), at],
      plus: [shop("app.use(express.static(__dirname + '/'));"), at],
      variable: [shop('const ROOT = path.resolve(__dirname); app.use(express.static(ROOT));'), at],
      package: [shop("app.use(require('serve-static')(__dirname));"), at],
      'another name': [shop("const { static: files } = express; app.use(express.static(__dirname, { index: 'index.html' }));"), at],
      'renamed import': [shop('', { 'server.js': "import express, { static as files } from 'express';\nconst app = express();\napp.use(files('.'));\napp.post('/api/a', async (req, res) => res.json(await save(req.body)));\n" }), ['server.js:3']],
      'in front of an address': [shop("app.use('/admin/files', express.static(__dirname));"), at],
      'parent of server/': [{ 'package.json': pkg('express'), 'server/index.js': express("app.use(express.static(path.join(__dirname, '..')));") }, ['server/index.js:4']],
      'constant in another file': [
        { 'package.json': pkg('express'), 'src/paths.js': "import path from 'node:path';\nexport const ROOT = path.join(import.meta.dirname, '..');\n", 'src/server.js': "import express from 'express';\nimport { ROOT } from './paths.js';\nconst app = express();\napp.use(express.static(ROOT));\napp.post('/api/a', async (req, res) => res.json(await save(req.body)));\n" },
        ['src/server.js:4'],
      ],
      'ES module': [shop('', { 'server.js': "import express from 'express';\nimport path from 'path';\nimport { fileURLToPath } from 'url';\nconst __dirname = path.dirname(fileURLToPath(import.meta.url));\nconst app = express();\napp.use(express.static(__dirname));\napp.post('/api/a', async (req, res) => res.json(await save(req.body)));\n" }), ['server.js:6']],
    });
  });

  it('knows Fastify, Koa, Hono, Nest, serve-handler and sendFile', async () => {
    const code = (text: string, ...deps: string[]): Files => ({ 'package.json': pkg(...deps), 'server.js': text, 'db.js': "import pg from 'pg';\nexport const pool = new pg.Pool();\n" });
    await check(served, {
      fastify: [code("import Fastify from 'fastify';\nimport fastifyStatic from '@fastify/static';\nconst app = Fastify();\napp.register(fastifyStatic, { root: import.meta.dirname, prefix: '/' });\n", 'fastify'), ['server.js:4']],
      'fastify require': [code("const app = require('fastify')();\napp.register(require('@fastify/static'), {\n  root: __dirname,\n});\n", 'fastify'), ['server.js:2']],
      koa: [code("const Koa = require('koa');\nconst serve = require('koa-static');\nconst app = new Koa();\napp.use(serve('.'));\n", 'koa'), ['server.js:4']],
      hono: [code("import { serveStatic } from '@hono/node-server/serve-static';\napp.get('*', serveStatic({ root: '.' }));\n", 'hono'), ['server.js:2']],
      'serve-handler': [code("import http from 'http';\nimport handler from 'serve-handler';\nhttp.createServer((req, res) => handler(req, res, { public: '.' })).listen(3000);\n", 'serve-handler'), ['server.js:3']],
      sendFile: [code("import express from 'express';\nconst app = express();\napp.get('/*', (req, res) => {\n  res.sendFile(req.params[0], { root: __dirname });\n});\n", 'express'), ['server.js:4']],
      nest: [{ 'package.json': JSON.stringify({ scripts: { start: 'node dist/main' }, dependencies: { '@nestjs/core': '11.0.0' } }), 'src/main.ts': "import { NestFactory } from '@nestjs/core';\nexport async function bootstrap() {\n  const app = await NestFactory.create(AppModule);\n  app.useStaticAssets(join(__dirname, '..'));\n}\n", 'src/db.ts': "import pg from 'pg';\nexport const pool = new pg.Pool();\n" }, ['src/main.ts:4']],
    });
  });

  it('counts the files that the server writes next to itself', async () => {
    const store = "const fs = require('fs');\nconst FILE = require('path').join(__dirname, 'data', 'users.json');\nexports.save = (users) => fs.writeFileSync(FILE, JSON.stringify(users));\n";
    const [f] = await served(shop('app.use(express.static(__dirname));', { 'store.js': store }));
    expect(f!.message).toContain('data/users.json');
    const [sqlite] = await served(shop('app.use(express.static(__dirname));', { 'store.js': "const Database = require('better-sqlite3');\nmodule.exports = new Database('shop.sqlite');\n" }));
    expect(sqlite!.message).toContain('shop.sqlite');
  });

  it('tells lists about people from lists for everyone', async () => {
    const writes = (name: string) => shop("app.use('/data', express.static('data'));", { 'store.js': `require('fs').writeFileSync('data/${name}', JSON.stringify(list));\n` });
    await check(served, { people: [writes('customers.json'), ['server.js:4']], scores: [writes('scores.json'), []], 'a name that only begins alike': [writes('leaderboard.json'), []] });
  });

  it('knows a front end and a command line tool from a server', async () => {
    await check(served, {
      'front end with a key of its own': [{ 'package.json': pkg('express'), 'server.js': "const express = require('express');\nexpress().use(express.static(__dirname)).listen(3000);\n", 'src/ai.js': "import OpenAI from 'openai';\nexport const ai = new OpenAI({ apiKey: process.env.API_KEY });\n" }, []],
      'command line tool': [{ 'package.json': pkg('express'), 'bin/preview.js': express('app.use(express.static(process.cwd()));') }, []],
      'certificate for localhost': [{ 'package.json': pkg('express'), 'localhost-key.pem': '-----BEGIN ' + 'PRIVATE KEY-----\nabc\n', 'server.js': "const express = require('express');\nexpress().use(express.static(__dirname)).listen(3000);\n" }, []],
      'Cloudflare serves the upload': [{ 'package.json': pkg('hono'), '.env': ENV, 'index.js': "import { serveStatic } from 'hono/cloudflare-workers';\napp.use('/*', serveStatic({ root: './' }));\n" }, []],
    });
  });

  it('stays quiet when only the website is in the folder', async () => {
    await check(served, {
      public: [shop("app.use(express.static('public'));", { 'public/index.html': PAGE, '.env': ENV, 'data.db': 'x' }), []],
      dist: [shop("app.use(express.static(path.join(__dirname, 'dist')));"), []],
      client: [{ 'package.json': pkg('express'), 'server/index.js': express("app.use(express.static(path.join(__dirname, '../client')));"), 'client/index.html': PAGE, 'client/app.js': 'start();\n' }, []],
      library: [shop("app.use('/lib', express.static('node_modules/chart.js/dist'));"), []],
      'one page': [shop("app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));"), []],
      'one page by name': [shop("app.get('/:page', (req, res) => res.sendFile(`${req.params.page}.html`, { root: __dirname }));"), []],
      'server with nothing in it': [{ 'package.json': pkg('express'), 'server.js': "const express = require('express');\nconst app = express();\napp.use(express.static(__dirname));\napp.get('/', (req, res) => res.sendFile(__dirname + '/index.html'));\napp.listen(3000);\n", 'index.html': PAGE }, []],
      // Express does not serve names that begin with a dot.
      'only .env, Express': [{ 'package.json': pkg('express'), 'server.js': "const express = require('express');\nconst app = express();\napp.use(express.static(__dirname));\n", '.env': ENV }, []],
      'mounted path, Hono': [{ 'package.json': pkg('hono'), '.env': ENV, 'index.js': "import { serveStatic } from 'hono/bun';\napp.use('/static/*', serveStatic({ root: './' }));\napp.get('/favicon.ico', serveStatic({ path: './favicon.ico' }));\n" }, []],
      'plugin without serving': [{ 'package.json': pkg('fastify'), 'server.js': "const app = require('fastify')();\napp.register(require('@fastify/static'), { root: __dirname, serve: false });\napp.register(routes, { root: __dirname });\n", 'db.js': "require('pg');\n" }, []],
    });
  });

  it('knows that compiled code runs from another folder', async () => {
    const ts = (serve: string, scripts: Record<string, string>): Files => ({ 'package.json': JSON.stringify({ scripts, dependencies: { express: '5.0.0' } }), 'src/server.ts': express(serve) });
    await check(served, {
      'dist/server.js serves dist/': [ts('app.use(express.static(__dirname));', { start: 'node dist/server.js' }), []],
      'dist/../public': [ts("app.use(express.static(path.join(__dirname, '../public')));", { start: 'node dist/server.js' }), []],
      'dist/.. is the project': [ts("app.use(express.static(path.join(__dirname, '..')));", { start: 'node dist/server.js' }), ['src/server.ts:4']],
      'tsx runs it in place': [ts('app.use(express.static(__dirname));', { start: 'tsx src/server.ts' }), ['src/server.ts:4']],
      'not known how it runs': [ts('app.use(express.static(__dirname));', {}), []],
      'bundled, so nobody can say': [{ 'package.json': '{"scripts":{"start":"node dist/index.js"}}', 'server/index.ts': express("app.use(express.static(path.join(__dirname, '..')));") }, []],
    });
  });

  it('follows the folder through helpers, settings and modules', async () => {
    const at = ['server.js:4'];
    const mount = "const express = require('express');\nexports.mount = function mount(app, dir) { app.use(express.static(dir)); };\n";
    const paths = "const path = require('path');\nmodule.exports = { root: __dirname, web: path.join(__dirname, 'public') };\n";
    const esm = (serve: string): Files => ({ 'package.json': '{"type":"module","dependencies":{"express":"5.0.0"}}', 'backend/server.js': `import express from 'express';\nimport path from 'path';\nconst __dirname = path.resolve();\nconst app = express();\napp.use(express.static(${serve}));\napp.post('/api/a', async (req, res) => res.json(await save(req.body)));\n` });
    await check(served, {
      helper: [shop("const { mount } = require('./lib'); mount(app, __dirname);", { 'lib.js': "const express = require('express');\nfunction mount(app, dir) { app.use(express.static(dir)); }\nmodule.exports = { mount };\n" }), at],
      'helper, public folder': [shop("const { mount } = require('./lib'); mount(app, path.join(__dirname, 'public'));", { 'lib.js': mount }), []],
      settings: [shop("const paths = require('./paths'); app.use(express.static(paths.root));", { 'paths.js': paths }), at],
      'settings, public folder': [shop("const paths = require('./paths'); app.use(express.static(paths.web));", { 'paths.js': paths }), []],
      'settings in the same file': [shop('const conf = { port: 3000, web: process.cwd() }; app.use(express.static(conf.web));'), at],
      'exports.X': [shop("const { ROOT } = require('./paths'); app.use(express.static(ROOT));", { 'paths.js': "module.exports.ROOT = require('path').resolve('./');\n" }), at],
      // An argument named like a variable of the file has nothing to do with it.
      'argument with the same name': [shop('const opts = { dir: __dirname }; module.exports = function (opts) { app.use(express.static(opts.dir)); };'), []],
      'names in a loop': [shop("const dir = __dirname; ['css', 'img'].forEach((dir) => app.use('/' + dir, express.static(dir)));"), []],
      // ES modules have no __dirname of their own: this one is the folder the app is started in.
      'own __dirname': [esm('__dirname'), ['backend/server.js:5']],
      'own __dirname, built front end': [esm("path.join(__dirname, '/frontend/dist')"), []],
    });
  });

  it('knows Deno, Elysia and Bun, and a serveStatic that is not from Hono', async () => {
    const code = (text: string): Files => ({ 'package.json': pkg('elysia', 'pg'), 'server.ts': text, 'db.ts': "import pg from 'pg';\nexport const pool = new pg.Pool();\n", '.env': ENV });
    const deno = (body: string) => code(`import { serveDir } from 'jsr:@std/http/file-server';\nDeno.serve((req) => {\n  const path = new URL(req.url).pathname;\n  ${body}\n});\n`);
    const bun = (body: string) => code(`Bun.serve({ fetch(req) {\n  const url = new URL(req.url);\n  ${body}\n} });\n`);
    await check(served, {
      deno: [deno("return serveDir(req, { fsRoot: '.' });"), ['server.ts:4']],
      'deno, no folder named': [deno('return serveDir(req);'), ['server.ts:4']],
      'deno public': [deno("return serveDir(req, { fsRoot: 'public', urlRoot: 'static' });"), []],
      'deno, one address': [deno("if (path.startsWith('/static')) return serveDir(req);"), []],
      elysia: [code("import { Elysia } from 'elysia';\nimport { staticPlugin } from '@elysiajs/static';\nnew Elysia().use(staticPlugin({ assets: '.', prefix: '/' })).listen(3000);\n"), ['server.ts:3']],
      'elysia, its own default': [code("import { Elysia } from 'elysia';\nimport { staticPlugin } from '@elysiajs/static';\nnew Elysia().use(staticPlugin()).listen(3000);\n"), []],
      bun: [bun("return new Response(Bun.file('.' + url.pathname));"), ['server.ts:3']],
      'bun public': [bun('return new Response(Bun.file(`./public${url.pathname}`));'), []],
      'bun, one address': [bun("if (url.pathname.startsWith('/assets/')) return new Response(Bun.file('.' + url.pathname));"), []],
      'helper of the project': [code("import { serveStatic } from './web';\nserveStatic({ app, port: 3000 });\n"), []],
      restify: [code("const { serveStatic } = restify.plugins;\nserver.get('/*', serveStatic({ directory: './public' }));\n"), []],
    });
  });

  it('knows which names the app refuses first', async () => {
    const list = "app.get(['/server.js', '/package.json'], (req, res) => res.sendStatus(404));";
    await check(served, {
      'list of addresses': [shop(`${list} app.use(express.static('.'));`), ['server.js:4']],
      'list above': [shop(`${list}\napp.use(express.static('.'));`), []],
      'list too late': [shop(`app.use(express.static('.'));\n${list}`), ['server.js:4']],
      'no names with a dot': [shop("app.use((req, res, next) => (req.path.includes('/.') || req.path.endsWith('.js') ? res.sendStatus(404) : next()));\napp.use(express.static('.'));"), []],
      'looked up in a list': [shop("app.use((req, res, next) => (['/server.js', '/orders.json'].includes(req.path) ? res.sendStatus(404) : next()));\napp.use(express.static('.'));"), []],
      // This one answers for the API and keeps no file back.
      '404 for the API': [shop("app.use(express.static('.'));\napp.get('*', (req, res) => {\n  if (req.path.startsWith('/api')) return res.status(404).json({ error: 'Not found' });\n  res.sendFile(path.join(__dirname, 'index.html'));\n});"), ['server.js:4']],
    });
    const [f] = await served(shop(`${list}\napp.use(express.static('.'));`, { 'store.js': "module.exports = new (require('better-sqlite3'))('shop.db');\nconst Database = require('better-sqlite3');\nnew Database('shop.db');\n" }));
    expect(f!.message).toContain('shop.db');
    expect(f!.message).not.toContain('server.js and');
  });

  it('tells code from text, and the real server from a stand-in for the host', async () => {
    const TEMPLATE = "const SERVER = `\nconst app = express();\napp.use(express.static('.'));\n`;\n";
    await check(served, {
      'template for another project': [{ 'package.json': pkg('pg'), 'create.js': `const { Pool } = require('pg');\n${TEMPLATE}exports.create = (dir) => write(dir, SERVER);\n` }, []],
      'real server below a template': [shop("const clean = (s) => s.replace(/[`'\"]/g, '');\nconst page = (name) => `<h1>${clean(name)}</h1>\n<p>It's you</p>\n`;\napp.use(express.static(__dirname));"), ['server.js:8']],
      // Vercel runs api/, and server.js imitates it on the developer's computer.
      'stand-in for Vercel': [shop("app.use(express.static('.'));", { 'vercel.json': '{}', 'api/orders.js': "import pg from 'pg';\nexport default async (req, res) => res.json(await pg.query('select 1'));\n" }), []],
      'Vercel runs the server itself': [shop("app.use(express.static('.'));", { 'vercel.json': '{"builds":[{"src":"server.js","use":"@vercel/node"}]}' }), ['server.js:4']],
    });
  });

  it('stays quiet in development, behind a filter or a login, and where the path is not known', async () => {
    await check(served, {
      'dev only': [shop("if (process.env.NODE_ENV !== 'production') {\n  app.use(express.static('.'));\n}"), []],
      'else branch': [shop("if (process.env.NODE_ENV === 'production') {\n  app.use(express.static('dist'));\n} else {\n  app.use(express.static('.'));\n}"), []],
      filter: [shop("app.use((req, res, next) => (/\\.(env|db|js)$/.test(req.path) ? res.sendStatus(404) : next()));\napp.use(express.static(__dirname));"), []],
      'login in the same call': [shop("app.use('/admin/files', requireAdmin, express.static(__dirname));"), []],
      login: [shop("app.use(basicAuth({ users }));\napp.use(express.static(__dirname));"), []],
      'from the environment': [shop('app.use(express.static(process.env.WEB_ROOT));'), []],
      'a choice': [shop("app.use(express.static(fs.existsSync('dist') ? 'dist' : '.'));"), []],
      argument: [shop('const serve = (dir) => { app.use(express.static(dir)); };'), []],
      comment: [shop('// app.use(express.static(__dirname));'), []],
      'text about code': [shop("console.log('do not use app.use(express.static(__dirname)) here');"), []],
      'serve.js that starts the app': [{ 'package.json': JSON.stringify({ scripts: { start: 'node serve.js' }, dependencies: { express: '5.0.0' } }), 'serve.js': express('app.use(express.static(process.cwd()));') }, ['serve.js:4']],
      'helper script': [{ 'package.json': pkg('express'), 'scripts/preview.js': express('app.use(express.static(process.cwd()));') }, []],
      test: [{ 'package.json': pkg('express'), 'test/server.test.js': express('app.use(express.static(process.cwd()));') }, []],
      'desktop app': [{ 'package.json': pkg('express', 'electron'), 'main.js': express('app.use(express.static(__dirname));') }, []],
    });
  });
});

describe('project-served: servers in Python', () => {
  const flask = (body: string, more: Files = {}): Files => ({ 'requirements.txt': 'flask\n', 'app.py': `import os\nfrom flask import Flask, request, send_from_directory\n${body}`, ...more });
  const ROUTE = "@app.post('/api/orders')\ndef order():\n    return save(request.json)\n";

  it('finds a catch-all route over the project folder', async () => {
    const all = (head: string, folder: string) => flask(`${head}app = Flask(__name__)\n\n@app.route('/<path:path>')\ndef files(path):\n    return send_from_directory(${folder}, path)\n`, { '.env': ENV });
    await check(served, {
      base: [all('BASE = os.path.dirname(os.path.abspath(__file__))\n', 'BASE'), ['app.py:8']],
      dot: [all('', "'.'"), ['app.py:7']],
      pathlib: [all('from pathlib import Path\nBASE = Path(__file__).resolve().parent\n', 'BASE'), ['app.py:9']],
      root: [all('', 'app.root_path'), ['app.py:7']],
      'public folder': [all('', "os.path.join(app.root_path, 'public')"), []],
    });
    const [f] = await served(all('', "'.'"));
    expect(f).toMatchObject({ severity: 'critical' });
  });

  it('knows what a route lets through', async () => {
    const route = (path: string, body: string) => flask(`app = Flask(__name__)\n\n@app.route('${path}')\ndef files(name):\n${body}`, { 'config/keys.py': 'import psycopg2\n' });
    await check(served, {
      'any depth': [route('/<path:name>', "    return send_from_directory('.', name)\n"), ['app.py:7']],
      'only the top folder, which has nothing': [route('/<name>', "    return send_from_directory('.', name)\n"), []],
      'pages only': [route('/<name>', "    return send_from_directory('.', f'{name}.html')\n"), []],
      'a folder of images': [route('/<path:name>', "    return send_from_directory('images', name)\n"), []],
      'refused by name': [route('/<path:name>', "    if name.startswith('.') or name.endswith(('.py', '.db')): abort(404)\n    return send_from_directory('.', name)\n"), []],
      'refused by ending': [route('/<path:name>', "    if os.path.splitext(name)[1] not in {'.css', '.js'}:\n        abort(404)\n    return send_from_directory('.', name)\n"), []],
      'one fixed file': [flask("app = Flask(__name__)\n@app.route('/favicon.ico')\ndef icon():\n    return send_from_directory(app.root_path, 'favicon.ico')\n", { '.env': ENV }), []],
      checked: [route('/<path:name>', "    if not name.endswith(('.css', '.js')):\n        abort(404)\n    return send_from_directory('.', name)\n"), []],
      'number in the path': [route('/<int:name>', "    return send_from_directory('.', name)\n"), []],
    });
  });

  it('knows static_folder, StaticFiles, aiohttp and Django', async () => {
    const api = (serve: string): Files => ({ 'requirements.txt': 'fastapi\n', 'main.py': `from pathlib import Path\nfrom fastapi import FastAPI\nfrom fastapi.staticfiles import StaticFiles\nimport sqlalchemy\napp = FastAPI()\n${serve}\n` });
    await check(served, {
      'Flask .': [flask(`app = Flask(__name__, static_folder='.', static_url_path='')\n${ROUTE}`), ['app.py:3']],
      'Flask ..': [{ 'requirements.txt': 'flask\n', 'backend/app.py': `from flask import Flask, request\napp = Flask(__name__, static_folder='../', static_url_path='/')\n${ROUTE}` }, ['backend/app.py:2']],
      'Flask frontend': [{ 'requirements.txt': 'flask\n', 'backend/app.py': `from flask import Flask, request\napp = Flask(__name__, static_folder='../frontend/dist', static_url_path='/')\n${ROUTE}` }, []],
      'Flask templates in .': [flask(`app = Flask(__name__, template_folder='.')\n${ROUTE}`, { '.env': ENV }), []],
      'Flask, nothing private': [flask("app = Flask(__name__, static_folder='.', static_url_path='')\n@app.route('/')\ndef index():\n    return app.send_static_file('index.html')\n"), []],
      'StaticFiles .': [api("app.mount('/', StaticFiles(directory='.', html=True), name='site')"), ['main.py:6']],
      'StaticFiles path': [api('app.mount("/", StaticFiles(directory=Path(__file__).parent))'), ['main.py:6']],
      'StaticFiles static': [api("app.mount('/static', StaticFiles(directory='static'))"), []],
      'StaticFiles in debug': [api("if settings.DEBUG:\n    app.mount('/', StaticFiles(directory='.'))"), []],
      bottle: [{ 'requirements.txt': 'bottle\n', 'server.py': "from bottle import route, static_file\nimport sqlite3\n@route('/<name:path>')\ndef files(name):\n    return static_file(name, root='.')\n" }, ['server.py:5']],
      'bottle, one folder': [{ 'requirements.txt': 'bottle\n', 'server.py': "from bottle import route, static_file\nimport sqlite3\n@route('/<name:path>')\ndef files(name):\n    return static_file(name, root='static')\n" }, []],
      tornado: [{ 'requirements.txt': 'tornado\n', 'server.py': "import tornado.web, psycopg2\napp = tornado.web.Application([(r'/(.*)', tornado.web.StaticFileHandler, {'path': '.'})])\n" }, ['server.py:2']],
      whitenoise: [{ 'requirements.txt': 'django\n', 'db.sqlite3': 'x', 'site/settings.py': "from pathlib import Path\nBASE_DIR = Path(__file__).resolve().parent.parent\nWHITENOISE_ROOT = BASE_DIR\n" }, ['site/settings.py:3']],
      aiohttp: [{ 'requirements.txt': 'aiohttp\n', 'web_app.py': "import asyncpg\nfrom aiohttp import web\napp = web.Application()\napp.router.add_static('/', '.')\n" }, ['web_app.py:4']],
      django: [{ 'requirements.txt': 'django\n', 'db.sqlite3': 'x', 'site/settings.py': "from pathlib import Path\nBASE_DIR = Path(__file__).resolve().parent.parent\nSTATICFILES_DIRS = [BASE_DIR]\n" }, ['site/settings.py:3']],
      'django static': [{ 'requirements.txt': 'django\n', 'db.sqlite3': 'x', 'site/settings.py': "from pathlib import Path\nBASE_DIR = Path(__file__).resolve().parent.parent\nSTATICFILES_DIRS = [BASE_DIR / 'static', ('docs', BASE_DIR / 'docs')]\n" }, []],
    });
  });

  it('sees through names that are put together, and filters in a variable or a function', async () => {
    const route = (body: string) => flask(`app = Flask(__name__)\n\n@app.route('/<path:name>')\ndef files(name):\n${body}`, { 'config/keys.py': 'import psycopg2\n' });
    await check(served, {
      'page that exists, or the start page': [route("    if name and os.path.exists(name):\n        return send_from_directory('.', name)\n    return send_from_directory('.', 'index.html')\n"), ['app.py:8']],
      'ending in a variable': [route("    ext = os.path.splitext(name)[1].lower()\n    if ext not in OK:\n        abort(404)\n    return send_from_directory('.', name)\n"), []],
      'ending added': [route("    file = name + '.html'\n    return send_from_directory('.', file)\n"), []],
      'ending added to the same name': [route("    name = f'{name}.html'\n    return send_from_directory('.', name)\n"), []],
      'function that decides': [route("    if hidden(name):\n        abort(404)\n    return send_from_directory('.', name)\n"), []],
      'folder above': [{ 'requirements.txt': 'flask\n', 'backend/app.py': `import os\nfrom flask import Flask, request\nROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), os.pardir))\napp = Flask(__name__, static_folder=ROOT)\n${ROUTE}` }, ['backend/app.py:4']],
      'server in a prompt': [flask(`import sqlite3\nPROMPT = """Write this:\n\napp = Flask(__name__, static_folder='.')\n"""\nsqlite3.connect('jobs.db')\napp = Flask(__name__)\n`), []],
      'server below a prompt': [flask(`PROMPT = """You are a shop's helper.\nBe short.\n"""\napp = Flask(__name__, static_folder='.')\n${ROUTE}`), ['app.py:6']],
    });
  });

  it('knows the file server that comes with Python', async () => {
    const SAVE = "    def do_POST(self):\n        sqlite3.connect('orders.db').execute('insert into orders values (1)')\n";
    const server = (body: string, start = "HTTPServer(('', 8000), App).serve_forever()"): Files => ({ 'index.html': PAGE, 'public/index.html': PAGE, 'server.py': `import os, sqlite3\nfrom http.server import HTTPServer, SimpleHTTPRequestHandler\nclass App(SimpleHTTPRequestHandler):\n${body}${start}\n` });
    const get = (body: string) => server(`    def do_GET(self):\n${body}${SAVE}`);
    await check(served, {
      'answers POST itself': [server(SAVE), ['server.py:6']],
      'one address of its own, files for the rest': [get("        if self.path == '/api':\n            return self.orders()\n        super().do_GET()\n"), ['server.py:10']],
      'files under one address': [get("        if self.path.startswith('/static/'):\n            return super().do_GET()\n        self.orders()\n"), []],
      'refuses other files': [get("        if not self.path.endswith(('.html', '.css')):\n            return self.send_error(404)\n        super().do_GET()\n"), []],
      'only this computer': [server(SAVE, "HOST, PORT = '127.0.0.1', 8000\nHTTPServer((HOST, PORT), App).serve_forever()"), []],
      'folder of its own': [server(`    def __init__(self, *args, **kw):\n        super().__init__(*args, directory='public', **kw)\n${SAVE}`), []],
      'changes folder first': [server(SAVE, "os.chdir('public')\nHTTPServer(('', 8000), App).serve_forever()"), []],
      'preview without code of its own': [{ 'server.py': "import sqlite3\nfrom http.server import HTTPServer, SimpleHTTPRequestHandler\nHTTPServer(('', 8000), SimpleHTTPRequestHandler).serve_forever()\n" }, []],
    });
  });

  it('knows the Django view that serves a folder', async () => {
    const django = (path: string, folder: string): Files => ({
      'requirements.txt': 'django\n',
      'shop/settings.py': "from pathlib import Path\nBASE_DIR = Path(__file__).resolve().parent.parent\nMEDIA_ROOT = BASE_DIR / 'media'\nDATABASES = {'default': {'ENGINE': 'django.db.backends.sqlite3', 'NAME': BASE_DIR / 'db.sqlite3'}}\n",
      'shop/urls.py': `from django.conf import settings\nfrom django.views.static import serve\nurlpatterns = [\n    re_path(r'^${path}$', serve, {'document_root': settings.${folder}}),\n]\n`,
    });
    await check(served, {
      project: [django('(?P<path>.*)', 'BASE_DIR'), ['shop/urls.py:4']],
      uploads: [django('media/(?P<path>.*)', 'MEDIA_ROOT'), []],
      'two fixed files': [django('(?P<path>robots.txt|favicon.ico)', 'BASE_DIR'), []],
    });
    const [f] = await served(django('(?P<path>.*)', 'BASE_DIR'));
    expect(f!.message).toContain('db.sqlite3');
  });

  it('expects a .env where the code loads one', async () => {
    const [f] = await served(flask("from dotenv import load_dotenv\nload_dotenv()\nKEY = os.environ['OPENAI_API_KEY']\napp = Flask(__name__, static_folder='.')\n"));
    expect(f).toMatchObject({ file: 'app.py', line: 6, severity: 'critical' });
    expect(f!.message).toContain('download .env and app.py');
  });
});

describe('project-served: hosting, images and server configs', () => {
  const SITE: Files = { 'index.html': PAGE };

  it('reads what a hosting config publishes', async () => {
    const firebase = (hosting: object, more: Files = {}): Files => ({ ...SITE, 'firebase.json': JSON.stringify({ hosting }, null, 2), ...more });
    const netlify = (toml: string, more: Files = {}): Files => ({ ...SITE, 'netlify.toml': toml, ...more });
    const wrangler = (text: string, more: Files = {}, name = 'wrangler.toml'): Files => ({ ...SITE, [name]: text, ...more });
    await check(served, {
      'firebase .': [firebase({ public: '.', ignore: [] }, { 'backup.sql': DUMP }), ['firebase.json:3']],
      'firebase, ignored': [firebase({ public: '.', ignore: ['firebase.json', '**/.*', '*.sql'] }, { 'backup.sql': DUMP, '.env': ENV }), []],
      'firebase, default list': [firebase({ public: '.' }, { '.env': ENV }), []],
      'firebase public': [firebase({ public: 'public' }, { 'backup.sql': DUMP }), []],
      'plain site': [firebase({ public: '.', ignore: [] }), []],
      'netlify .': [netlify('[build]\n  publish = "."\n', { 'export/customers.sql': DUMP }), ['netlify.toml:2']],
      'netlify /': [netlify('[build]\n  command = ""\n  publish = "/"\n', { 'netlify/functions/pay.js': "const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);\nexports.handler = async () => ({ statusCode: 200 });\n" }), ['netlify.toml:3']],
      'netlify dist': [netlify('[build]\n  publish = "dist"\n', { 'backup.sql': DUMP }), []],
      'netlify base': [netlify('[build]\n  base = "site"\n  publish = "."\n', { 'backup.sql': DUMP, 'site/index.html': PAGE }), []],
      'netlify, migrations': [netlify('[build]\n  publish = "."\n', { 'supabase/migrations/1_users.sql': 'create table users (id int, email text);\n' }), []],
      'wrangler .': [wrangler('name = "shop"\n[assets]\ndirectory = "./"\n', { '.env': ENV }), ['wrangler.toml:3']],
      'wrangler inline': [wrangler('name = "shop"\nassets = { directory = "." }\n', { '.env': ENV }), ['wrangler.toml:2']],
      'wrangler json': [wrangler('{\n  // the site\n  "assets": { "directory": "." },\n}\n', { '.env': ENV }, 'wrangler.jsonc'), ['wrangler.jsonc:3']],
      'wrangler, ignored': [wrangler('[assets]\ndirectory = "."\n', { '.env': ENV, '.assetsignore': '.env\n.git\n' }), []],
      'wrangler public': [wrangler('[assets]\ndirectory = "public"\n', { '.env': ENV }), []],
      // Built from git, where the file is not.
      'render, .env only on this computer': [{ ...SITE, 'render.yaml': 'services:\n  - type: web\n    staticPublishPath: .\n', '.env': ENV, '.gitignore': '.env\n' }, []],
      'render, key in git': [{ ...SITE, 'render.yaml': 'services:\n  - type: web\n    staticPublishPath: .\n', 'certs/site.key': '-----BEGIN ' + 'PRIVATE KEY-----\nabc\n' }, ['render.yaml:3']],
    });
  });

  it('works out what an image serves', async () => {
    const image = (docker: string, more: Files = {}): Files => ({ ...SITE, Dockerfile: docker, '.env': ENV, ...more });
    await check(served, {
      nginx: [image('FROM nginx:alpine\nCOPY . /usr/share/nginx/html\n'), ['Dockerfile:2']],
      workdir: [image('FROM nginx\nWORKDIR /usr/share/nginx/html\nRUN rm -rf ./*\nCOPY ./ .\n'), ['Dockerfile:4']],
      'dockerignore list': [image('FROM nginx:alpine\nCOPY . /usr/share/nginx/html\n', { '.dockerignore': '.git\n.env*\n' }), []],
      'dockerignore for another folder': [image('FROM nginx:alpine\nCOPY . /usr/share/nginx/html\n', { '.dockerignore': 'api/.env\n' }), ['Dockerfile:2']],
      'removed again': [image('FROM nginx:alpine\nCOPY . /usr/share/nginx/html\nRUN rm -f /usr/share/nginx/html/.env\n'), []],
      'nothing private': [{ ...SITE, Dockerfile: 'FROM nginx\nCOPY . /usr/share/nginx/html\n' }, []],
      'only dist': [image('FROM node:22 AS build\nWORKDIR /app\nCOPY . .\nRUN npm run build\nFROM nginx\nCOPY --from=build /app/dist /usr/share/nginx/html\n'), []],
      'all of the build stage': [image('FROM node:22 AS build\nWORKDIR /app\nCOPY . .\nRUN npm run build\nFROM nginx\nCOPY --from=build /app /usr/share/nginx/html\n'), ['Dockerfile:6']],
      'compose builds from one folder': [image('FROM nginx\nCOPY . /usr/share/nginx/html\n', { 'site/index.html': PAGE, 'compose.yaml': 'services:\n  web:\n    build:\n      context: ./site\n      dockerfile: ../Dockerfile\n' }), []],
      'docker/Dockerfile': [{ ...SITE, '.env': ENV, 'docker/Dockerfile': 'FROM nginx\nCOPY . /usr/share/nginx/html\n' }, ['docker/Dockerfile:2']],
      'not a web root': [image('FROM node:22\nWORKDIR /app\nCOPY . .\nCMD ["node", "server.js"]\n'), []],
      'one folder': [image('FROM nginx\nCOPY site/ /usr/share/nginx/html/\n', { 'site/index.html': PAGE }), []],
      'config points at another folder': [image('FROM nginx\nCOPY . /usr/share/nginx/html\nCOPY nginx.conf /etc/nginx/conf.d/default.conf\n', { 'nginx.conf': 'server {\n  listen 80;\n  root /usr/share/nginx/html/public;\n}\n' }), []],
      'config keeps dotfiles back': [image('FROM nginx\nCOPY . /usr/share/nginx/html\nCOPY nginx.conf /etc/nginx/conf.d/default.conf\n', { 'nginx.conf': 'server {\n  root /usr/share/nginx/html;\n  location / { try_files $uri /index.html; }\n  location ~ /\\. { deny all; }\n}\n' }), []],
      serve: [image('FROM node:22\nWORKDIR /app\nCOPY . .\nCMD ["npx", "serve", "-s", ".", "-l", "3000"]\n'), ['Dockerfile:4']],
      'serve build': [image('FROM node:22\nWORKDIR /app\nCOPY . .\nRUN npm run build\nCMD ["npx", "serve", "-s", "build", "-l", "3000"]\n'), []],
      python: [image('FROM python:3.13\nCOPY . /srv\nWORKDIR /srv\nCMD python -m http.server 8080\n'), ['Dockerfile:4']],
      'npm start': [image('FROM node:22\nWORKDIR /app\nCOPY . .\nCMD ["npm", "start"]\n', { 'package.json': '{"scripts":{"start":"http-server -p 8080 -c-1"}}' }), ['Dockerfile:4']],
      'npm start, public': [image('FROM node:22\nWORKDIR /app\nCOPY . .\nCMD ["npm", "start"]\n', { 'package.json': '{"scripts":{"start":"http-server -p 8080 -c-1"}}', 'public/index.html': PAGE }), []],
    });
  });

  it('says how a file that is not in git gets there', async () => {
    const files = { ...SITE, '.env': ENV, '.gitignore': '.env\n', Dockerfile: 'FROM nginx\nCOPY . /usr/share/nginx/html\n' };
    const [f] = await served(files);
    expect(f).toMatchObject({ severity: 'high', file: 'Dockerfile' });
    expect(f!.message).toContain('published from a computer that has it');
  });

  it('reads start commands outside images', async () => {
    const start = (command: string, more: Files = {}): Files => ({ ...SITE, 'package.json': JSON.stringify({ scripts: { start: command } }, null, 2), 'shop.db': 'x', ...more });
    await check(served, {
      'http-server .': [start('http-server . -p 8080'), ['package.json:3']],
      'npx serve': [start('npx serve'), ['package.json:3']],
      'serve dist': [start('serve -s dist'), []],
      'behind a password': [start('http-server . --username me --password "$PW"'), []],
      'serve.json': [start('serve', { 'serve.json': '{"public":"web"}', 'web/index.html': PAGE }), []],
      'other tools': [start('vite preview && ng serve && mkdocs serve'), []],
      // Only on this computer, and only when its owner starts it.
      'only server code, at home': [start('npx serve .', { 'shop.db': '', 'api/pay.js': "require('stripe');\n" }), []],
      'hosted elsewhere': [start('npx serve .', { 'vercel.json': '{}' }), []],
      Procfile: [{ ...SITE, Procfile: 'web: python3 -m http.server $PORT\n', 'shop.db': 'x' }, ['Procfile:1']],
      'Procfile, folder': [{ ...SITE, Procfile: 'web: python3 -m http.server $PORT --directory site\n', 'shop.db': 'x', 'site/index.html': PAGE }, []],
      railway: [{ ...SITE, 'railway.json': '{\n  "deploy": { },\n  "startCommand": "npx http-server ./ -p 80"\n}\n', 'shop.db': 'x' }, ['railway.json:3']],
    });
  });

  it('reads commands that publish a folder, and the script that an image starts', async () => {
    const deploy = (command: string, more: Files = {}): Files => ({ ...SITE, 'package.json': JSON.stringify({ scripts: { deploy: command } }, null, 2), '.env': ENV, 'dist/index.html': PAGE, ...more });
    const image = (script: string): Files => ({ ...SITE, Dockerfile: 'FROM python:3.13\nWORKDIR /app\nCOPY . .\nCMD ["./start.sh"]\n', 'start.sh': `#!/bin/sh\n${script}`, '.env': ENV });
    await check(served, {
      'wrangler pages': [deploy('wrangler pages deploy . --project-name shop'), ['package.json:3']],
      'wrangler pages, dist': [deploy('npm run build && wrangler pages deploy --project-name shop ./dist'), []],
      netlify: [deploy('netlify deploy --prod --dir=.', { 'backup.sql': DUMP }), ['package.json:3']],
      // Netlify leaves out names that begin with a dot.
      'netlify, only .env': [deploy('netlify deploy --prod --dir=.'), []],
      'netlify, dist': [deploy('netlify deploy --prod --dir=dist', { 'backup.sql': DUMP }), []],
      's3 for everyone': [deploy('aws s3 sync . s3://shop --acl public-read'), ['package.json:3']],
      's3 without .env': [deploy('aws s3 sync . s3://shop --acl public-read --exclude ".env*"'), []],
      's3, private copy': [deploy('aws s3 sync . s3://shop-backup'), []],
      'gh-pages, build': [deploy('gh-pages -d build'), []],
      'start.sh': [image('python worker.py &\npython -m http.server 8000\n'), ['Dockerfile:4']],
      'start.sh with a real server': [image('python manage.py migrate\nexec gunicorn shop.wsgi\n'), []],
    });
  });

  it('reads nginx when something proves which folder is meant', async () => {
    const conf = (body: string, more: Files = {}): Files => ({ 'requirements.txt': 'flask\n', 'manage.py': 'import django\n', '.env': ENV, 'static/app.css': 'a{}\n', 'deploy/nginx.conf': `server {\n  listen 80;\n${body}\n}\n`, ...more });
    const proxied = '  location /static/ { alias /var/www/shop/static/; }\n';
    await check(served, {
      'root under try_files': [conf(`  root /var/www/shop;\n${proxied}  location / { try_files $uri @app; }\n  location @app { proxy_pass http://127.0.0.1:8000; }`), ['deploy/nginx.conf:3']],
      alias: [conf(`${proxied}  location /files/ { alias /var/www/shop/; }`), ['deploy/nginx.conf:4']],
      'everything goes to the app': [conf(`  root /var/www/shop;\n${proxied}  location / { proxy_pass http://127.0.0.1:8000; }`), []],
      'dotfiles refused': [conf(`  root /var/www/shop;\n${proxied}  location / { try_files $uri @app; }\n  location ~ /\\.(?!well-known) { return 404; }`), []],
      'only the static folder': [conf(proxied), []],
      'not known what is there': [conf('  root /var/www/html;\n  location / { try_files $uri /index.html; }'), []],
      'systemd names the folder': [conf('  root /srv/shop;\n  location / { try_files $uri @app; }', { 'deploy/shop.service': '[Service]\nWorkingDirectory=/srv/shop\nExecStart=/srv/venv/bin/gunicorn app:app\n' }), ['deploy/nginx.conf:3']],
      compose: [{ ...SITE, '.env': ENV, 'docker-compose.yml': 'services:\n  web:\n    image: nginx:alpine\n    volumes:\n      - ./:/usr/share/nginx/html:ro\n' }, ['docker-compose.yml:5']],
      'compose, one folder': [{ ...SITE, '.env': ENV, 'site/index.html': PAGE, 'docker-compose.yml': 'services:\n  web:\n    image: nginx:alpine\n    volumes:\n      - ./site:/usr/share/nginx/html:ro\n' }, []],
    });
  });
});

describe('project-served: files lying in a public folder', () => {
  it('finds dumps, databases, keys and lists of people', async () => {
    const people = ['name,email', ...Array.from({ length: 30 }, (_, i) => `Person ${i},person${i}@mail${i}.net`)].join('\n');
    const app = (more: Files): Files => ({ 'package.json': pkg('next'), 'public/logo.svg': '<svg/>', ...more });
    await check(served, {
      dump: [app({ 'public/backup.sql': DUMP }), ['public/backup.sql:1']],
      database: [app({ 'public/data/prod.sqlite': 'x' }), ['public/data/prod.sqlite:1']],
      'database with accounts': [app({ 'public/app.db': 'SQLite format 3 CREATE TABLE users (id integer, email text, password_hash text)' }), ['public/app.db:1']],
      'database about places': [app({ 'public/places.db': 'SQLite format 3 CREATE TABLE places (id integer, name text, lat real)' }), []],
      'public keys and proofs': [app({ 'public/.well-known/assetlinks.json': '[]', 'public/release-signing.pub.pem': '-----BEGIN PUBLIC KEY-----\nabc\n', 'public/server.pem': '-----BEGIN CERTIFICATE-----\nabc\n' }), []],
      env: [app({ 'public/.env': ENV }), ['public/.env:1']],
      'env, Express keeps it back': [{ 'package.json': pkg('express'), 'public/.env': ENV, 'public/index.html': PAGE }, []],
      key: [app({ 'public/service-account.json': '{"private_key": "-----BEGIN ' + 'PRIVATE KEY-----abc"}' }), ['public/service-account.json:1']],
      people: [app({ 'public/export.csv': people }), ['public/export.csv:1']],
      // user1@, user2@ and so on are the demo data of a template.
      'made-up people': [app({ 'public/users.json': JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ email: `user${i}@gmail.com` }))) }), []],
      'a page loads it by a name it puts together': [app({ 'public/api/users.json': JSON.stringify(people.split('\n')), 'app/load.ts': 'export const load = (name: string) => fetch(`/api/${name}.json`);\n' }), []],
      'site content': [app({ 'public/data.json': '[{"title":"Chairs","price":20}]', 'public/files/price-list.csv': 'item,price\nchair,20\n' }), []],
      'a page loads it': [app({ 'public/team.json': JSON.stringify(people.split('\n')), 'app/page.tsx': "export default async function Page() { return fetch('/team.json'); }\n" }), []],
      'database that runs in the browser': [{ 'package.json': pkg('vite', 'sql.js'), 'public/words.sqlite': 'x' }, []],
      'sample to download': [app({ 'public/downloads/sample-dump.sql': DUMP }), []],
      'same file, not public': [app({ 'backups/backup.sql': DUMP, 'prisma/migrations/1/migration.sql': DUMP }), []],
      'not a website': [{ 'public/backup.sql': DUMP }, []],
    });
  });

  it('reports such a file once, where it lies', async () => {
    expect(placesOf(await served(shop("app.use(express.static('public'));", { 'public/backup.sql': DUMP })))).toEqual(['public/backup.sql:1']);
  });
});

// ---------------------------------------------------------------------------

describe('bundledSecrets: build configs', () => {
  const vite = (body: string, more: Files = {}): Files => ({ 'package.json': pkg('vite', 'react'), 'vite.config.ts': `import { defineConfig, loadEnv } from 'vite';\n${body}`, ...more });
  const studio = (third = ", ''") => `export default defineConfig(({ mode }) => {\n  const env = loadEnv(mode, '.'${third});\n  return {\n    define: {\n      'process.env.API_KEY': JSON.stringify(env.GEMINI_API_KEY),\n    },\n  };\n});\n`;
  const USES: Files = { 'src/ai.ts': 'export const ai = make(process.env.API_KEY);\n' };

  it('follows a key from the environment into the page', async () => {
    const [f, ...rest] = await bundled(vite(studio(), USES));
    expect(rest).toEqual([]);
    expect(f).toMatchObject({ rule: 'public-secret', severity: 'critical', file: 'vite.config.ts', line: 6 });
    expect(f!.message).toContain('GEMINI_API_KEY');
    expect(f!.message).toContain('src/ai.ts');
    expect(f!.fix).toContain('server route');
  });

  it('says less when no page uses it', async () => {
    expect(await bundled(vite(studio()))).toMatchObject([{ line: 6, severity: 'medium' }]);
    expect(await bundled(vite(studio(), { 'server/ai.ts': USES['src/ai.ts']! }))).toMatchObject([{ severity: 'medium' }]);
  });

  it('reads define in its many spellings', async () => {
    const at = (n: number) => [`vite.config.ts:${n}`];
    await check(bundled, {
      'constant name': [vite("export default defineConfig({\n  define: { __KEY__: `'${process.env.OPENAI_API_KEY}'` },\n});\n", { 'src/a.js': 'call(__KEY__);\n' }), at(3)],
      variable: [vite("const key = process.env.OPENAI_API_KEY ?? '';\nconst define = { 'import.meta.env.KEY': JSON.stringify(key) };\nexport default defineConfig({ define });\n", { 'src/a.vue': '<script setup>call(import.meta.env.KEY)</script>\n' }), at(3)],
      destructured: [vite("const { OPENAI_API_KEY: key } = process.env;\nexport default defineConfig({ define: { KEY: JSON.stringify(key) } });\n", { 'src/a.js': 'call(KEY);\n' }), at(3)],
      nested: [vite("export default defineConfig({ define: { 'process.env': { NODE_ENV: '\"production\"', DATABASE_URL: JSON.stringify(process.env.DATABASE_URL) } } });\n", { 'src/a.js': 'call(process.env.DATABASE_URL);\n' }), at(2)],
      'whole environment': [vite("export default defineConfig(({ mode }) => {\n  const env = loadEnv(mode, process.cwd(), '');\n  return { define: { 'process.env': env } };\n});\n"), at(4)],
      'whole environment as text': [vite("export default defineConfig({ define: { 'process.env': JSON.stringify(process.env) } });\n"), at(2)],
      spread: [vite("export default defineConfig({ define: { 'process.env': { ...process.env } } });\n"), at(2)],
      'every variable by name': [vite("export default defineConfig(({ mode }) => {\n  const env = loadEnv(mode, '.', '');\n  return {\n    define: Object.fromEntries(Object.entries(env).map(([k, v]) => [`process.env.${k}`, JSON.stringify(v)])),\n  };\n});\n", { 'src/a.js': 'call(process.env.OPENAI_API_KEY, process.env.THEME);\n' }), at(5)],
      'loop over the environment': [vite("const define = {};\nfor (const k in process.env) {\n  define[`process.env.${k}`] = JSON.stringify(process.env[k]);\n}\nexport default defineConfig({ define });\n", { 'src/a.js': 'call(process.env.OPENAI_API_KEY);\n' }), at(3)],
      envPrefix: [vite("export default defineConfig({ envPrefix: ['VITE_', 'OPENAI_'] });\n", { 'src/a.ts': 'call(import.meta.env.OPENAI_API_KEY);\n' }), at(2)],
      'empty envPrefix': [vite("export default defineConfig({ envPrefix: '' });\n"), at(2)],
    });
  });

  it('knows Next.js, webpack, rspack, esbuild, Expo and Nuxt', async () => {
    const next = (config: string, more: Files = {}): Files => ({ 'package.json': pkg('next'), 'next.config.js': config, ...more });
    const PAGE_TSX = "'use client';\nexport default function Pay() { return pay(process.env.STRIPE_SECRET_KEY); }\n";
    const webpack = (plugin: string, more: Files = {}): Files => ({ 'package.json': pkg('webpack'), 'webpack.config.js': `const webpack = require('webpack');\nconst Dotenv = require('dotenv-webpack');\nmodule.exports = {\n  plugins: [${plugin}],\n};\n`, 'src/index.js': 'ask(process.env.OPENAI_API_KEY);\n', ...more });
    await check(bundled, {
      'next env': [next('module.exports = {\n  env: {\n    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,\n  },\n};\n', { 'app/pay.tsx': PAGE_TSX }), ['next.config.js:3']],
      'next, everything': [next('module.exports = { env: { ...process.env } };\n', { 'app/pay.tsx': PAGE_TSX }), ['next.config.js:1']],
      'expo, everything': [{ 'package.json': pkg('expo'), 'app.config.js': 'export default {\n  extra: { ...process.env },\n};\n' }, ['app.config.js:2']],
      'next public runtime config': [next('module.exports = { publicRuntimeConfig: { token: process.env.OPENAI_API_KEY } };\n'), ['next.config.js:1']],
      'next server runtime config': [next('module.exports = { serverRuntimeConfig: { token: process.env.OPENAI_API_KEY } };\n'), []],
      DefinePlugin: [webpack("new webpack.DefinePlugin({ 'process.env.OPENAI_API_KEY': JSON.stringify(process.env.OPENAI_API_KEY) })"), ['webpack.config.js:4']],
      EnvironmentPlugin: [webpack("new webpack.EnvironmentPlugin(['NODE_ENV', 'OPENAI_API_KEY'])"), ['webpack.config.js:4']],
      'EnvironmentPlugin with defaults': [webpack("new webpack.EnvironmentPlugin({ OPENAI_API_KEY: '' })"), ['webpack.config.js:4']],
      'dotenv-webpack': [webpack('new Dotenv()'), ['webpack.config.js:4']],
      'dotenv-webpack, nothing used': [webpack('new Dotenv()', { 'src/index.js': 'ask(process.env.API_URL);\n', '.env.example': 'OPENAI_API_KEY=\n' }), []],
      'webpack for node': [webpack("new webpack.EnvironmentPlugin(['OPENAI_API_KEY'])], target: 'node', x: ["), []],
      rspack: [{ 'package.json': pkg('@rspack/core'), 'rspack.config.mjs': "import { rspack } from '@rspack/core';\nexport default { plugins: [new rspack.DefinePlugin({ KEY: JSON.stringify(process.env.GROQ_KEY) })] };\n", 'src/a.js': 'ask(KEY);\n' }, ['rspack.config.mjs:2']],
      esbuild: [{ 'package.json': pkg('esbuild'), 'build.mjs': "import esbuild from 'esbuild';\nawait esbuild.build({ entryPoints: ['src/a.js'], bundle: true, define: { 'process.env.KEY': JSON.stringify(process.env.RESEND_API_KEY) } });\n", 'src/a.js': 'ask(process.env.KEY);\n' }, ['build.mjs:2']],
      'esbuild for node': [{ 'package.json': pkg('esbuild'), 'build.mjs': "import esbuild from 'esbuild';\nawait esbuild.build({ entryPoints: ['src/a.js'], platform: 'node', define: { 'process.env.KEY': JSON.stringify(process.env.RESEND_API_KEY) } });\n", 'src/a.js': 'ask(process.env.KEY);\n' }, []],
      expo: [{ 'package.json': pkg('expo'), 'app.config.js': 'export default {\n  name: "shop",\n  extra: {\n    openaiKey: process.env.OPENAI_API_KEY,\n    eas: { projectId: process.env.EAS_PROJECT_ID },\n  },\n};\n' }, ['app.config.js:4']],
      nuxt: [{ 'package.json': pkg('nuxt'), 'nuxt.config.ts': 'export default defineNuxtConfig({\n  runtimeConfig: {\n    stripe: process.env.STRIPE_SECRET_KEY,\n    public: {\n      ai: { key: process.env.OPENAI_API_KEY },\n      base: process.env.API_BASE,\n    },\n  },\n});\n' }, ['nuxt.config.ts:5']],
      'nuxt, private part': [{ 'package.json': pkg('nuxt'), 'nuxt.config.ts': 'export default defineNuxtConfig({\n  runtimeConfig: { stripe: process.env.STRIPE_SECRET_KEY, public: { base: process.env.API_BASE } },\n});\n' }, []],
    });
  });

  it('knows that Next.js writes it into server code only when no client component uses it', async () => {
    const files = { 'package.json': pkg('next'), 'next.config.js': 'module.exports = { env: { STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY } };\n', 'lib/pay.ts': 'export const pay = () => charge(process.env.STRIPE_SECRET_KEY);\n' };
    expect(await bundled({ ...files, 'app/api/pay/route.ts': "import { pay } from '../../../lib/pay';\nexport const POST = () => pay();\n" })).toMatchObject([{ severity: 'medium' }]);
    expect(await bundled({ ...files, 'app/button.tsx': "'use client';\nimport { pay } from '../lib/pay';\nexport const Button = () => pay();\n" })).toMatchObject([{ severity: 'critical' }]);
  });

  it('follows definitions made by a function, in another file and by other plugins', async () => {
    const USE: Files = { 'src/a.js': 'ask(process.env.OPENAI_API_KEY);\n' };
    const KEY = "{ 'process.env.OPENAI_API_KEY': JSON.stringify(process.env.OPENAI_API_KEY) }";
    await check(bundled, {
      function: [vite("function defines(env) {\n  return { 'process.env.OPENAI_API_KEY': JSON.stringify(env.OPENAI_API_KEY) };\n}\nexport default defineConfig(({ mode }) => ({ define: defines(loadEnv(mode, '.', '')) }));\n", USE), ['vite.config.ts:3']],
      'one variable of loadEnv': [vite("export default defineConfig(({ mode }) => ({ define: { K: JSON.stringify(loadEnv(mode, '.', '').OPENAI_API_KEY) } }));\n", { 'src/a.js': 'ask(K);\n' }), ['vite.config.ts:2']],
      'one public variable of loadEnv': [vite("export default defineConfig(({ mode }) => ({ define: { K: JSON.stringify(loadEnv(mode, '.', '').API_URL) } }));\n", { 'src/a.js': 'ask(K, process.env.OPENAI_API_KEY);\n' }), []],
      'another file': [vite("import { keys } from './config/keys';\nexport default defineConfig({ define: keys });\n", { ...USE, 'config/keys.ts': `export const keys = ${KEY};\n` }), ['vite.config.ts:3']],
      'plugin, everything': [vite("import Env from 'vite-plugin-environment';\nconst EnvironmentPlugin = Env;\nexport default defineConfig({ plugins: [EnvironmentPlugin('all')] });\n", USE), ['vite.config.ts:4']],
      'plugin, one prefix': [vite("import EnvironmentPlugin from 'vite-plugin-environment';\nexport default defineConfig({ plugins: [EnvironmentPlugin('all', { prefix: 'APP_' })] });\n", USE), []],
      'webpack inside Next.js': [{ 'package.json': pkg('next'), 'next.config.js': 'module.exports = { webpack: (config, { webpack }) => {\n  config.plugins.push(new webpack.EnvironmentPlugin(process.env));\n  return config;\n} };\n', 'app/chat.tsx': "'use client';\nexport const ask = () => call(process.env.OPENAI_API_KEY);\n" }, ['next.config.js:2']],
      'Vue CLI': [{ 'package.json': pkg('@vue/cli-service'), 'vue.config.js': "module.exports = { chainWebpack: (config) => config.plugin('define').tap((args) => {\n  args[0]['process.env'].OPENAI_API_KEY = JSON.stringify(process.env.OPENAI_API_KEY);\n  return args;\n}) };\n", ...USE }, ['vue.config.js:2']],
      'config shown as text': [vite(`const HELP = \`\nexport default { define: ${KEY} };\n\`;\nexport default defineConfig({});\n`, USE), []],
      'esbuild for a worker': [{ 'package.json': pkg('esbuild'), 'build.mjs': `import { build } from 'esbuild';\nawait build({ entryPoints: ['worker/index.ts'], define: ${KEY} });\n`, 'worker/index.ts': 'ask(process.env.OPENAI_API_KEY);\n' }, []],
      // The settings of a Firebase website, apiKey included, are public by design.
      'Firebase under plain names': [vite('export default defineConfig({ define: { K: JSON.stringify(process.env.API_KEY), D: JSON.stringify(process.env.AUTH_DOMAIN) } });\n', { 'src/a.js': 'initializeApp({ apiKey: K, authDomain: D });\n' }), []],
    });
  });

  it('calls it a risk, not a leak, when only server code uses the key', async () => {
    const define = "export default { define: { 'process.env.CMS_TOKEN': JSON.stringify(process.env.CMS_TOKEN) } };\n";
    const USE = "fetch('https://cms.io', { headers: { Authorization: process.env.CMS_TOKEN } })";
    const next = { 'package.json': pkg('next'), 'next.config.js': 'module.exports = { env: { CMS_TOKEN: process.env.CMS_TOKEN } };\n', 'lib/cms.ts': `export interface Post { id: string }\nexport const load = () => ${USE};\n` };
    const severity = async (files: Files) => (await bundled(files)).map((f) => f.severity);
    const page = (body: string): Files => ({ ...next, 'pages/index.tsx': `import { load } from '../lib/cms';\n${body}` });
    expect(await severity(page('export async function getServerSideProps() { return { props: { posts: await load() } }; }\nexport default function Home() { return null; }\n'))).toEqual(['medium']);
    expect(await severity(page('export async function getServerSideProps() { return { props: {} }; }\nexport default function Home() { return <button onClick={load} />; }\n'))).toEqual(['critical']);
    expect(await severity({ ...next, 'app/list.tsx': "'use client';\nimport { type Post } from '../lib/cms';\nexport const List = (p: { posts: Post[] }) => p.posts.length;\n" })).toEqual(['medium']);
    const astro = (file: string): Files => ({ 'package.json': pkg('astro'), 'astro.config.mjs': define, 'src/pages/index.astro': file });
    expect(await severity(astro(`---\nconst r = await ${USE};\n---\n<h1>News</h1>\n`))).toEqual(['medium']);
    expect(await severity(astro(`<h1>News</h1>\n<script>\n  ${USE};\n</script>\n`))).toEqual(['critical']);
    // Followed from index.html: lib/ is only used by api/.
    const site = (main: string): Files => ({ 'package.json': pkg('vite'), 'vite.config.js': define, 'index.html': '<script type="module" src="/src/main.ts"></script>', 'src/main.ts': main, 'lib/cms.ts': next['lib/cms.ts'], 'api/posts.ts': "import { load } from '../lib/cms';\nexport default load;\n" });
    expect(await severity(site("fetch('/api/posts');\n"))).toEqual(['medium']);
    expect(await severity(site("import { load } from '../lib/cms';\nload();\n"))).toEqual(['critical']);
  });

  it('stays quiet about what is meant to be public, and what is not copied', async () => {
    const body = (define: string) => vite(`export default defineConfig(({ mode, command }) => {\n  const env = loadEnv(mode, '.', '');\n  return { define: { ${define} } };\n});\n`, { 'src/a.js': 'ask(KEY, process.env.KEY);\n' });
    await check(bundled, {
      'proxy and port': [vite("export default defineConfig(({ mode }) => {\n  const env = loadEnv(mode, '.', '');\n  return { server: { port: Number(env.PORT), proxy: { '/api': { target: env.API_URL, headers: { authorization: env.API_SECRET } } } }, plugins: [sentry({ authToken: env.SENTRY_AUTH_TOKEN })] };\n});\n"), []],
      version: [body("__VERSION__: JSON.stringify(pkg.version), 'process.env.NODE_ENV': JSON.stringify(mode), __FLAG__: env.NEW_UI === 'on'"), []],
      'publishable keys': [body('KEY: JSON.stringify(env.SUPABASE_ANON_KEY), A: JSON.stringify(env.STRIPE_PUBLISHABLE_KEY), B: JSON.stringify(env.FIREBASE_API_KEY), C: JSON.stringify(env.GOOGLE_MAPS_API_KEY), D: JSON.stringify(env.POSTHOG_KEY)'), []],
      'an answer about the key': [body('KEY: JSON.stringify(!!env.OPENAI_API_KEY), A: Boolean(env.OPENAI_API_KEY), B: JSON.stringify(env.OPENAI_API_KEY ? "on" : "off")'), []],
      'only while developing': [body("KEY: mode === 'development' ? JSON.stringify(env.OPENAI_API_KEY) : '\"\"', ...(command === 'serve' ? { A: env.OPENAI_API_KEY } : {})"), []],
      'only VITE_ names loaded': [vite(studio(''), USES), []],
      'filtered by prefix': [vite("export default defineConfig(({ mode }) => {\n  const env = loadEnv(mode, '.', '');\n  return { define: Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith('APP_')).map(([k, v]) => [k, v])) };\n});\n", { 'src/a.js': 'ask(process.env.OPENAI_API_KEY);\n' }), []],
      'loop over chosen names': [vite("const define = {};\nfor (const k in process.env) if (k.startsWith('APP_')) define[`process.env.${k}`] = JSON.stringify(process.env[k]);\nexport default defineConfig({ define });\n", { 'src/a.js': 'call(process.env.OPENAI_API_KEY);\n' }), []],
      'empty process.env': [body("'process.env': {}, global: 'globalThis'"), []],
      'keys of payment pages': [body('KEY: JSON.stringify(env.STRIPE_KEY), A: JSON.stringify(env.RAZORPAY_KEY_ID), B: JSON.stringify(env.APP_ENV)'), []],
      'two public prefixes': [vite("export default defineConfig({ envPrefix: ['VITE_', 'PUBLIC_'] });\n", { 'src/a.ts': 'call(import.meta.env.OPENAI_API_KEY);\n' }), []],
      comment: [vite(`/*\n${studio()}*/\nexport default defineConfig({});\n`, USES), []],
      'google key for maps': [vite("export default defineConfig({ define: { KEY: JSON.stringify(process.env.GOOGLE_API_KEY) } });\n", { 'src/a.js': "load('https://maps.googleapis.com/maps/api/js?key=' + KEY);\n" }), []],
      'server build': [vite("export default defineConfig({ build: { ssr: 'src/server.ts' }, define: { KEY: JSON.stringify(process.env.OPENAI_API_KEY) } });\n", { 'src/a.js': 'ask(KEY);\n' }), []],
      'test config': [{ 'package.json': pkg('vite'), 'vitest.config.ts': "export default { define: { KEY: JSON.stringify(process.env.OPENAI_API_KEY) } };\n", 'src/a.js': 'ask(KEY);\n' }, []],
      'public url in Next': [{ 'package.json': pkg('next'), 'next.config.js': 'module.exports = { env: { API_URL: process.env.API_URL, BUILD: process.env.VERCEL_GIT_COMMIT_SHA } };\n' }, []],
      // public-secret reports names with a public prefix itself.
      'prefixed name': [body('KEY: JSON.stringify(env.VITE_OPENAI_API_KEY)'), []],
    });
  });
});

describe('bundledSecrets: keys that travel without a list', () => {
  it('knows tools that write every variable they meet into the app', async () => {
    const phone = (code: string): Files => ({ 'package.json': pkg('react-native', 'react-native-dotenv', 'react-native-config'), 'src/a.js': code });
    const parcel = (app: string, more: Files = {}): Files => ({ 'package.json': pkg('parcel'), 'src/index.html': '<script type="module" src="./app.js"></script>', 'src/app.js': app, ...more });
    await check(bundled, {
      'react-native-dotenv': [phone("import { OPENAI_API_KEY } from '@env';\nask(OPENAI_API_KEY);\n"), ['src/a.js:1']],
      'react-native-dotenv, public values': [phone("import { SUPABASE_URL, SUPABASE_ANON_KEY } from '@env';\n"), []],
      'react-native-dotenv, Firebase': [phone("import { API_KEY, AUTH_DOMAIN } from '@env';\ninitializeApp({ apiKey: API_KEY, authDomain: AUTH_DOMAIN });\n"), []],
      'react-native-config': [phone("import Config from 'react-native-config';\nask(Config.OPENAI_API_KEY);\n"), ['src/a.js:2']],
      'react-native-config, public values': [phone("import Config from 'react-native-config';\nask(Config.API_URL, Config.GOOGLE_MAPS_API_KEY);\n"), []],
      parcel: [parcel('ask(process.env.OPENAI_API_KEY);\n'), ['src/app.js:1']],
      'parcel, key in a function': [parcel("fetch('/api/chat');\n", { 'netlify/functions/chat.js': 'exports.handler = () => ask(process.env.OPENAI_API_KEY);\n' }), []],
      'parcel, switched off': [parcel('ask(process.env.OPENAI_API_KEY);\n', { 'package.json': '{"dependencies":{"parcel":"2"},"@parcel/transformer-js":{"inlineEnvironment":false}}' }), []],
    });
  });

  it('knows what a Next.js page on the server hands to the browser', async () => {
    const app = (props: string, more: Files = {}): Files => ({
      'package.json': pkg('next'),
      'app/page.tsx': `import Chat from '../ui/chat';\nexport default function Page() {\n  return <Chat onDone={() => 1 > 0} ${props} />;\n}\n`,
      'ui/chat.tsx': "'use client';\nexport default function Chat({ apiKey }: { apiKey: string }) { return ask(apiKey); }\n",
      ...more,
    });
    const pages = (props: string): Files => ({ 'package.json': pkg('next'), 'pages/index.js': `export async function getServerSideProps() {\n  const key = process.env.OPENAI_API_KEY;\n  const models = await ask(key);\n  return { props: ${props} };\n}\nexport default function Home(props) { return null; }\n` });
    await check(bundled, {
      'to a client component': [app('apiKey={process.env.OPENAI_API_KEY!}'), ['app/page.tsx:3']],
      'to a server component': [app('apiKey={process.env.OPENAI_API_KEY!}', { 'ui/chat.tsx': 'export default async function Chat({ apiKey }: { apiKey: string }) { return ask(apiKey); }\n' }), []],
      'only whether there is one': [app('ready={!!process.env.OPENAI_API_KEY}'), []],
      'public keys': [app('token={process.env.MAPBOX_TOKEN} publicApiKey={process.env.COPILOT_API_KEY} stripe={process.env.STRIPE_PUBLISHABLE_KEY}'), []],
      'page properties': [pages('{ key, models }'), ['pages/index.js:4']],
      'page properties without it': [pages('{ models, ready: Boolean(key) }'), []],
    });
    const [f] = await bundled(app('apiKey={process.env.OPENAI_API_KEY!}'));
    expect(f).toMatchObject({ rule: 'public-secret', severity: 'critical' });
    expect(f!.message).toContain('OPENAI_API_KEY is handed to Chat, which runs in the browser');
  });
});

describe('bundledSecrets: a paid service called from the page', () => {
  const app = (code: string, more: Files = {}): Files => ({ 'package.json': pkg('vite', 'openai'), 'src/chat.ts': code, ...more });

  it('finds the key of the project, whatever it is called', async () => {
    await check(bundled, {
      openrouter: [app("import OpenAI from 'openai';\nconst ai = new OpenAI({ baseURL: 'https://openrouter.ai/api/v1', apiKey: import.meta.env.VITE_OPENROUTER_KEY, dangerouslyAllowBrowser: true });\n"), ['src/chat.ts:2']],
      'vague name': [app("import OpenAI from 'openai';\nconst key = localStorage.getItem('key') || import.meta.env.VITE_AI;\nconst ai = new OpenAI({ apiKey: key, dangerouslyAllowBrowser: true });\n"), ['src/chat.ts:3']],
      'from a config file': [app("import { config } from './config';\nconst ai = new GoogleGenAI({ apiKey: config.ai });\n", { 'src/config.ts': 'export const config = { ai: import.meta.env.VITE_AI };\n' }), ['src/chat.ts:2']],
      'plain fetch': [app("export const ask = () => fetch('https://api.groq.com/v1', { headers: { Authorization: `Bearer ${import.meta.env.VITE_GROQ_KEY}` } });\n"), ['src/chat.ts:1']],
      vue: [{ 'package.json': pkg('vite', 'vue'), 'src/Chat.vue': '<script setup>\nask(import.meta.env.VITE_GEMINI_KEY);\n</script>\n' }, ['src/Chat.vue:2']],
      'once per variable': [app("ask(import.meta.env.VITE_GROQ_KEY);\nask(import.meta.env.VITE_GROQ_KEY);\n", { '.env': 'VITE_GROQ_KEY=abc\n' }), ['src/chat.ts:1']],
    });
  });

  it('stays quiet about the visitor’s own key, a proxy, servers and public keys', async () => {
    await check(bundled, {
      'typed in by the visitor': [app("import OpenAI from 'openai';\nexport const make = (apiKey: string) => new OpenAI({ apiKey, dangerouslyAllowBrowser: true });\nexport const saved = () => new OpenAI({ apiKey: localStorage.getItem('key')!, dangerouslyAllowBrowser: true });\n"), []],
      'short-lived key': [app("export async function talk() {\n  const { ephemeralKey } = await (await fetch('/api/session')).json();\n  return new OpenAI({ apiKey: ephemeralKey, dangerouslyAllowBrowser: true });\n}\n"), []],
      'payment page': [app('loadStripe(import.meta.env.VITE_STRIPE_KEY);\nnew Razorpay({ key: import.meta.env.VITE_RAZORPAY_KEY_ID });\n'), []],
      'no real key': [app("const ai = new OpenAI({ apiKey: 'unused', baseURL: '/api/openai', dangerouslyAllowBrowser: true });\n"), []],
      'own proxy': [app("const ai = new OpenAI({ baseURL: '/api/ai', apiKey: import.meta.env.VITE_AI, dangerouslyAllowBrowser: true });\n"), []],
      server: [{ 'package.json': pkg('express', 'openai'), 'server.js': "import OpenAI from 'openai';\nexport const ai = new OpenAI({ apiKey: process.env.OPENROUTER_KEY });\n" }, []],
      'code shown on a help page': [app("const SAMPLE = `\nconst ai = new OpenAI({ apiKey: import.meta.env.VITE_AI, dangerouslyAllowBrowser: true });\n`;\n"), []],
      test: [app('', { 'src/chat.test.ts': "const ai = new OpenAI({ apiKey: import.meta.env.VITE_OPENROUTER_KEY, dangerouslyAllowBrowser: true });\n" }), []],
      'public keys': [app('ask(import.meta.env.VITE_SUPABASE_ANON_KEY, import.meta.env.VITE_STRIPE_KEY, import.meta.env.VITE_MAPBOX_TOKEN, import.meta.env.VITE_OPENAI_MODEL, import.meta.env.VITE_DEEPGRAM_PUBLIC_KEY);\n'), []],
      // public-secret reports these two itself: one by its name, one by what .env holds.
      'real key in .env': [app('ask(import.meta.env.VITE_GROQ_KEY);\n', { '.env': `VITE_GROQ_KEY=${FAKE_AWS_KEY}\n` }), []],
      'known name': [app('const ai = new OpenAI({ apiKey: import.meta.env.VITE_OPENAI_API_KEY, dangerouslyAllowBrowser: true });\n'), []],
    });
  });
});

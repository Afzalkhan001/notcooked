// Sign-ins that anyone can pass. A line that must be reported ends in a BUG comment; every other line must stay quiet.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { IndexStore } from '../store.js';
import { cleanupProjects, fakeJwt, makeProject, placesOf } from '../test-helpers.js';
import type { Finding } from '../types.js';
import { agentFileSecrets, knownLogin } from './known.js';
import { hardcodedSecret, scanTextForSecrets } from './secrets.js';

afterAll(cleanupProjects);

type Files = Record<string, string>;
const PKG = '{"scripts":{"start":"node server.js"},"dependencies":{"express":"5.0.0","jsonwebtoken":"9.0.0","bcrypt":"6.0.0","express-session":"1.18.0"}}';
const NEXT = '{"dependencies":{"next":"15.0.0","jose":"6.0.0","zod":"4.0.0","next-auth":"5.0.0"}}';
const PY = 'flask\nfastapi\npyjwt\nbcrypt\ndjango\n';

async function graphOf(files: Files): Promise<ProjectGraph> {
  const root = makeProject(files);
  const config = loadConfig(root);
  const store = new IndexStore(root);
  await indexProject(root, { config, store });
  const graph = new ProjectGraph(root, store.loadAll(), config);
  store.close();
  return graph;
}

const scan = async (files: Files): Promise<Finding[]> => knownLogin.run({ graph: await graphOf(files), setting: {}, online: false });
const marked = (files: Files) => Object.entries(files).flatMap(([file, text]) => text.split('\n').flatMap((l, i) => (/(?:\/\/|#|--) BUG/.test(l) ? [`${file}:${i + 1}`] : []))).sort();
/** One small project for each case: a check in one file counts for the whole project. */
const cases = (base: Files, all: Record<string, Files>) => {
  for (const [name, files] of Object.entries(all)) {
    it(name, async () => expect(placesOf(await scan({ ...base, ...files }))).toEqual(marked(files)));
  }
};
const SIGN = `const jwt = require('jsonwebtoken');
function issue(user) {
  return jwt.sign({ id: user.id, role: user.role }, SECRET);
}
module.exports = { issue };
`;

describe('signing keys: JavaScript and TypeScript', () => {
  cases({ 'package.json': PKG }, {
    'a fallback in a constant': { 'auth.js': `const SECRET = process.env.JWT_SECRET || 'supersecretkey'; // BUG\n${SIGN}` },
    'a plain value': { 'auth.js': `const SECRET = 'mysecret'; // BUG\n${SIGN}` },
    'a fallback written in the call': { 'auth.ts': `import jwt from 'jsonwebtoken';\nexport const check = (token: string) =>\n  jwt.verify(token, process.env.JWT_SECRET ?? 'change-me'); // BUG\n` },
    'named imports': { 'auth.ts': `import { sign, verify } from 'jsonwebtoken';\nconst key = process.env.JWT_SECRET || 'secret'; // BUG\nexport const a = (id: string) => sign({ id }, key);\nexport const b = (t: string) => verify(t, key);\n` },
    'another name for the library': { 'auth.js': `const tokens = require('jsonwebtoken');\nmodule.exports.issue = (u) => tokens.sign({ id: u.id }, process.env.KEY || 'dev-key'); // BUG\n` },
    'a config object in another file': {
      'src/config.ts': `export const config = {\n  port: process.env.PORT || 3000,\n  jwt: {\n    secret: process.env.JWT_SECRET || 'your-secret-key', // BUG\n  },\n};\n`,
      'src/auth.ts': `import jwt from 'jsonwebtoken';\nimport { config } from './config';\nexport const issue = (id: string) => jwt.sign({ id }, config.jwt.secret, { expiresIn: '7d' });\n`,
    },
    'a default export and a namespace import': {
      'src/env.ts': `export default {\n  JWT_SECRET: process.env.JWT_SECRET || 'secret123', // BUG\n};\n`,
      'src/keys.ts': `export const REFRESH = process.env.REFRESH_SECRET || 'refresh'; // BUG\n`,
      'src/auth.ts': `import jwt from 'jsonwebtoken';\nimport env from './env';\nimport * as keys from './keys';\nexport const issue = (id: string) => jwt.sign({ id }, env.JWT_SECRET);\nexport const refresh = (id: string) => jwt.sign({ id }, keys.REFRESH);\n`,
    },
    'module.exports and require': {
      'config/index.js': `module.exports = {\n  jwtSecret: process.env.JWT_SECRET || 'shhhh', // BUG\n};\n`,
      'auth.js': `const jwt = require('jsonwebtoken');\nconst config = require('./config');\nexports.issue = (u) => jwt.sign({ id: u.id }, config.jwtSecret);\n`,
    },
    'a helper that reads the setting': {
      'lib/secret.ts': `export function getSecret() {\n  return process.env.JWT_SECRET || 'fallback-secret'; // BUG\n}\n`,
      'lib/auth.ts': `import jwt from 'jsonwebtoken';\nimport { getSecret } from './secret';\nexport const issue = (id: string) => jwt.sign({ id }, getSecret());\n`,
    },
    'a helper that takes the default': {
      'lib/env.ts': `export function getEnv(name: string, fallback: string) {\n  return process.env[name] ?? fallback;\n}\n`,
      'lib/auth.ts': `import jwt from 'jsonwebtoken';\nimport { getEnv } from './env';\nconst secret = getEnv('JWT_SECRET', 'secret'); // BUG\nexport const issue = (id: string) => jwt.sign({ id }, secret);\n`,
    },
    'a default that is given when the variable is empty': { 'auth.ts': `import jwt from 'jsonwebtoken';\nlet secret = process.env.JWT_SECRET;\nif (!secret) {\n  console.warn('JWT_SECRET is not set');\n  secret = 'insecure'; // BUG\n}\nexport const issue = (id: string) => jwt.sign({ id }, secret as string);\n` },
    'a default in destructuring': { 'auth.js': `const jwt = require('jsonwebtoken');\nconst { JWT_SECRET = 'keyboard cat' } = process.env; // BUG\nexports.issue = (u) => jwt.sign({ id: u.id }, JWT_SECRET);\n` },
    'a choice on whether it is set': { 'auth.js': `const SECRET = process.env.JWT_SECRET ? process.env.JWT_SECRET : 'abc123'; // BUG\n${SIGN}` },
    'a named default': { 'auth.js': `const DEFAULT_SECRET = 'not-so-secret';\nconst SECRET = process.env.JWT_SECRET || DEFAULT_SECRET; // BUG\n${SIGN}` },
    'sessions and signed cookies': { 'server.js': `const express = require('express');\nconst session = require('express-session');\nconst app = express();\napp.use(session({\n  secret: process.env.SESSION_SECRET || 'keyboard cat', // BUG\n  resave: false,\n}));\napp.listen(3000);\n` },
    'a list of cookie keys': { 'server.js': `const cookieSession = require('cookie-session');\nconst app = require('express')();\napp.use(cookieSession({ name: 's', keys: [process.env.COOKIE_KEY || 'key1'] })); // BUG\napp.listen(3000);\n` },
    'passport, which checks the token': { 'passport.js': `const { Strategy, ExtractJwt } = require('passport-jwt');\nmodule.exports = new Strategy({\n  jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),\n  secretOrKey: process.env.JWT_SECRET || 'secret', // BUG\n}, async (payload, done) => done(null, payload));\n` },
    'Nest modules': { 'src/auth.module.ts': `import { JwtModule } from '@nestjs/jwt';\nimport { Module } from '@nestjs/common';\n@Module({\n  imports: [JwtModule.register({ secret: 'secretKey', signOptions: { expiresIn: '1d' } })], // BUG\n})\nexport class AuthModule {}\n` },
    'Nest config service': { 'src/jwt.strategy.ts': `import { PassportStrategy } from '@nestjs/passport';\nimport { ConfigService } from '@nestjs/config';\nexport class JwtStrategy extends PassportStrategy(Strategy) {\n  constructor(private configService: ConfigService) {\n    super({\n      secretOrKey: configService.get<string>('JWT_SECRET', 'secret'), // BUG\n    });\n  }\n}\n` },
    'a token of its own making': { 'session.ts': `import { createHmac } from 'node:crypto';\nconst SESSION_SECRET = process.env.SESSION_SECRET || 'dev'; // BUG\nexport function signSession(userId: string) {\n  return userId + '.' + createHmac('sha256', SESSION_SECRET).update(userId).digest('hex');\n}\n` },
    'set at the start of the program': { 'server.js': `process.env.JWT_SECRET = process.env.JWT_SECRET || 'letmein'; // BUG\nconst app = require('express')();\nrequire('./auth');\napp.listen(3000);\n`, 'auth.js': `const jwt = require('jsonwebtoken');\nexports.issue = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET);\n` },
  });

  cases({ 'package.json': PKG }, {
    'quiet: no fallback': { 'auth.js': `const SECRET = process.env.JWT_SECRET;\n${SIGN}` },
    'quiet: stops without the variable': { 'auth.js': `if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is missing');\nconst SECRET = process.env.JWT_SECRET || 'unused';\n${SIGN}` },
    'quiet: stops with the default in production': { 'auth.js': `const SECRET = process.env.JWT_SECRET || 'dev-secret';\nif (isProd && SECRET === 'dev-secret') throw new Error('set JWT_SECRET');\n${SIGN}` },
    'quiet: another file checks at start': {
      'auth.js': `const SECRET = process.env.JWT_SECRET || 'dev-secret';\n${SIGN}`,
      'server.js': `const needed = ['DATABASE_URL', 'JWT_SECRET'];\nfor (const name of needed) {\n  if (!process.env[name]) {\n    console.error(name + ' is missing');\n    process.exit(1);\n  }\n}\nrequire('./auth');\n`,
    },
    'quiet: a named check': { 'auth.js': `requireEnv('JWT_SECRET');\nconst SECRET = process.env.JWT_SECRET || '';\n${SIGN}` },
    'quiet: only in development': { 'auth.js': `const SECRET = process.env.JWT_SECRET || (process.env.NODE_ENV === 'production' ? fail() : 'dev');\n${SIGN}` },
    'quiet: a branch for development': { 'auth.js': `let SECRET = process.env.JWT_SECRET;\nif (!SECRET) {\n  if (process.env.NODE_ENV === 'production') {\n    throw new Error('JWT_SECRET is missing');\n  }\n  SECRET = 'dev';\n}\n${SIGN}` },
    'quiet: an if for tests': { 'auth.js': `let SECRET = process.env.JWT_SECRET;\nif (process.env.NODE_ENV === 'test') {\n  SECRET = 'test';\n}\n${SIGN}` },
    'quiet: random at start': { 'auth.js': `const SECRET = process.env.JWT_SECRET || require('crypto').randomBytes(32).toString('hex');\n${SIGN}` },
    'quiet: empty, which the library refuses': { 'auth.js': `const SECRET = process.env.JWT_SECRET || '';\n${SIGN}` },
    'quiet: never used to sign': { 'auth.js': `const PORT = process.env.PORT || '3000';\nconst LOG_LEVEL = process.env.LOG_LEVEL || 'info';\nconst APP_SECRET = process.env.APP_SECRET || 'unused';\nconst jwt = require('jsonwebtoken');\nexports.issue = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET);\n` },
    'quiet: tests, examples and scripts': {
      'auth.test.js': `const SECRET = 'test-secret';\n${SIGN}`,
      'tests/helpers.js': `const SECRET = 'test-secret';\n${SIGN}`,
      'examples/demo.js': `const SECRET = 'demo';\n${SIGN}`,
      'scripts/make-token.js': `const SECRET = process.env.JWT_SECRET || 'dev';\n${SIGN}`,
    },
    'quiet: comments and text about code': { 'docs.js': `// const SECRET = process.env.JWT_SECRET || 'secret'; jwt.sign({}, SECRET)\nconst help = "jwt.sign({ id }, process.env.JWT_SECRET || 'secret')";\nmodule.exports = { help };\n` },
    'quiet: a cache key': { 'cache.js': `const { createHmac } = require('crypto');\nexports.etag = (url) => createHmac('sha256', 'cache-v1').update(url).digest('hex');\n` },
    'quiet: a public key': { 'auth.ts': `import jwt from 'jsonwebtoken';\nconst PUBLIC = process.env.PUBLIC_KEY || 'x';\nexport const check = (t: string) => jwt.verify(t, PUBLIC, { algorithms: ['RS256'] });\n` },
  });

  cases({ 'package.json': NEXT }, {
    'jose, which wants bytes': { 'lib/session.ts': `import { SignJWT, jwtVerify } from 'jose';\nconst key = new TextEncoder().encode(process.env.SESSION_SECRET || 'secret'); // BUG\nexport const encrypt = (payload: object) => new SignJWT({ ...payload }).setProtectedHeader({ alg: 'HS256' }).sign(key);\nexport const decrypt = (t: string) => jwtVerify(t, key);\n` },
    'a schema for the environment': {
      'lib/env.ts': `import { z } from 'zod';\nconst schema = z.object({\n  DATABASE_URL: z.string().url(),\n  JWT_SECRET: z.string().min(8).default('supersecret'), // BUG\n});\nexport const env = schema.parse(process.env);\n`,
      'lib/auth.ts': `import { jwtVerify } from 'jose';\nimport { env } from './env';\nexport const check = (t: string) => jwtVerify(t, new TextEncoder().encode(env.JWT_SECRET));\n`,
    },
    'NextAuth and iron-session': {
      'auth.ts': `import NextAuth from 'next-auth';\nexport const { handlers, auth } = NextAuth({\n  secret: process.env.NEXTAUTH_SECRET || 'nextauth-secret', // BUG\n  providers: [],\n});\n`,
      'lib/session.ts': `export const sessionOptions = {\n  password: process.env.SESSION_PASSWORD || 'a password of thirty two letters', // BUG\n  cookieName: 'app',\n};\n`,
    },
    'quiet: a schema without a default': {
      'lib/env.ts': `import { z } from 'zod';\nexport const env = z.object({ JWT_SECRET: z.string().min(32) }).parse(process.env);\n`,
      'lib/auth.ts': `import { jwtVerify } from 'jose';\nimport { env } from './env';\nexport const check = (t: string) => jwtVerify(t, new TextEncoder().encode(env.JWT_SECRET));\n`,
    },
    'quiet: a schema elsewhere insists on it': {
      'lib/env.ts': `import { z } from 'zod';\nexport const env = z.object({\n  JWT_SECRET: z.string().min(32),\n}).parse(process.env);\n`,
      'lib/auth.ts': `import './env';\nimport { jwtVerify } from 'jose';\nexport const check = (t: string) => jwtVerify(t, new TextEncoder().encode(process.env.JWT_SECRET || 'x'));\n`,
    },
  });
});

describe('signing keys: Python', () => {
  cases({ 'requirements.txt': PY }, {
    'Flask': { 'app.py': `import os\nfrom flask import Flask\napp = Flask(__name__)\napp.secret_key = os.environ.get('SECRET_KEY', 'dev')  # BUG\n` },
    'Flask config': { 'app.py': `import os\nfrom flask import Flask\napp = Flask(__name__)\napp.config['SECRET_KEY'] = os.getenv('SECRET_KEY') or 'hard to guess string'  # BUG\napp.config['JWT_SECRET_KEY'] = 'jwt-secret'  # BUG\n` },
    'Flask config class that the app loads': {
      'config.py': `import os\n\nclass Config:\n    SECRET_KEY = os.environ.get('SECRET_KEY') or 'you-will-never-guess'  # BUG\n    DEBUG = False\n`,
      'app.py': `from flask import Flask\nfrom config import Config\napp = Flask(__name__)\napp.config.from_object(Config)\n`,
    },
    'FastAPI with PyJWT': { 'auth.py': `import os\nimport jwt\n\nSECRET_KEY = os.getenv("SECRET_KEY", "supersecretkey")  # BUG\nALGORITHM = "HS256"\n\ndef create_access_token(data: dict):\n    return jwt.encode(data, SECRET_KEY, algorithm=ALGORITHM)\n` },
    'pydantic settings': {
      'app/config.py': `from pydantic_settings import BaseSettings\n\nclass Settings(BaseSettings):\n    database_url: str\n    secret_key: str = "change-this"  # BUG\n\nsettings = Settings()\n`,
      'app/__init__.py': '',
      'app/auth.py': `from jose import jwt\nfrom app.config import settings\n\ndef create_access_token(data: dict):\n    return jwt.encode(data, settings.secret_key, algorithm="HS256")\n`,
    },
    'Django settings': { 'site/settings.py': `import os\nINSTALLED_APPS = []\nSECRET_KEY = os.environ.get("DJANGO_SECRET_KEY", "insecure")  # BUG\n` },
    'session middleware': { 'main.py': `from fastapi import FastAPI\nfrom starlette.middleware.sessions import SessionMiddleware\napp = FastAPI()\napp.add_middleware(SessionMiddleware, secret_key="secret")  # BUG\n` },
  });
  cases({ 'requirements.txt': PY }, {
    'quiet: the variable is needed': { 'auth.py': `import os\nimport jwt\n\nSECRET_KEY = os.environ["SECRET_KEY"]\n\ndef create_access_token(data: dict):\n    return jwt.encode(data, SECRET_KEY, algorithm="HS256")\n` },
    'quiet: raises with the default': { 'auth.py': `import os\nimport jwt\n\nSECRET_KEY = os.getenv("SECRET_KEY", "changeme")\nif SECRET_KEY == "changeme":\n    raise RuntimeError("set SECRET_KEY")\n\ndef create_access_token(data: dict):\n    return jwt.encode(data, SECRET_KEY, algorithm="HS256")\n` },
    'quiet: settings for development beside the real ones': {
      'config/settings/base.py': `INSTALLED_APPS = []\n`,
      'config/settings/local.py': `from .base import *\nINSTALLED_APPS = []\nSECRET_KEY = 'django-insecure-local'\n`,
      'config/settings/production.py': `import os\nfrom .base import *\nSECRET_KEY = os.environ['SECRET_KEY']\n`,
    },
    'quiet: a class for development': {
      'config.py': `import os\n\nclass DevelopmentConfig:\n    SECRET_KEY = 'dev'\n\nclass ProductionConfig:\n    SECRET_KEY = os.environ.get('SECRET_KEY')\n`,
      'app.py': `from flask import Flask\napp = Flask(__name__)\napp.config.from_object('config.ProductionConfig')\n`,
    },
    'quiet: the Flask tutorial, which loads the real one next': { 'app.py': `from flask import Flask\ndef create_app():\n    app = Flask(__name__)\n    app.config.from_mapping(SECRET_KEY='dev')\n    app.config.from_pyfile('config.py', silent=True)\n    return app\n` },
    'quiet: a check in the settings class': {
      'app/__init__.py': '',
      'app/config.py': `from pydantic import field_validator\nfrom pydantic_settings import BaseSettings\n\nclass Settings(BaseSettings):\n    secret_key: str = "changethis"\n\n    @field_validator("secret_key")\n    def check(cls, secret_key):\n        if secret_key == "changethis":\n            raise ValueError("set SECRET_KEY")\n        return secret_key\n\nsettings = Settings()\n`,
      'app/auth.py': `from jose import jwt\nfrom app.config import settings\n\ndef create_access_token(data: dict):\n    return jwt.encode(data, settings.secret_key, algorithm="HS256")\n`,
    },
  });
});

describe('signing keys: compose files', () => {
  const app = { 'package.json': PKG, 'auth.js': `const SECRET = process.env.JWT_SECRET;\n${SIGN}` };
  const service = (env: string, extra = '') => `services:\n  web:\n    image: app\n${extra}    environment:\n${env}\n  db:\n    image: postgres\n    environment:\n      POSTGRES_PASSWORD: postgres\n`;
  cases(app, {
    'a default': { 'docker-compose.yml': service('      JWT_SECRET: ${JWT_SECRET:-supersecretjwt} # BUG', '    restart: always\n') },
    'a default in a list': { 'compose.prod.yaml': service('      - JWT_SECRET=${JWT_SECRET:-secret} # BUG') },
    'a plain value on a server': { 'docker-compose.yml': service('      JWT_SECRET: mysecret # BUG', '    restart: unless-stopped\n') },
    'quiet: refuses to start': { 'docker-compose.yml': service('      JWT_SECRET: ${JWT_SECRET:?set it}', '    restart: always\n') },
    'quiet: no default': { 'docker-compose.yml': service('      JWT_SECRET: ${JWT_SECRET}') },
    'quiet: for development': {
      'docker-compose.dev.yml': service('      JWT_SECRET: ${JWT_SECRET:-dev}'),
      'docker-compose.override.yml': service('      JWT_SECRET: ${JWT_SECRET:-dev}'),
      'docker-compose.test.yml': service('      JWT_SECRET: test-secret', '    restart: always\n'),
      '.github/workflows/ci.yml': 'jobs:\n  test:\n    env:\n      JWT_SECRET: test-secret\n',
    },
    'quiet: runs the development server': { 'docker-compose.yml': service('      JWT_SECRET: ${JWT_SECRET:-dev}', '    command: npm run dev\n') },
    'quiet: production has a file of its own': { 'docker-compose.yml': service('      JWT_SECRET: ${JWT_SECRET:-dev}'), 'docker-compose.prod.yml': service('      JWT_SECRET: ${JWT_SECRET}') },
    'quiet: placeholders in an example': { '.env.example': 'JWT_SECRET=supersecretkey\n' },
  });
});

describe('fixed codes and passwords', () => {
  const route = (body: string, path = '/api/login') => `const express = require('express');\nconst app = express();\napp.post('${path}', async (req, res) => {\n${body}\n});\napp.listen(3000);\n`;
  cases({ 'package.json': PKG }, {
    'a one-time code that always works': { 'server.js': route(`  const { code, phone } = req.body;\n  const record = await db.codes.findOne({ phone });\n  if (code === '123456' || code === record.code) { // BUG\n    return res.json({ token: createSession(phone) });\n  }\n  res.status(401).end();`, '/api/verify-otp') },
    'turns away all but the fixed code': { 'server.js': route(`  const { otp } = req.body;\n  if (otp !== '000000') return res.status(401).json({ error: 'Invalid code' }); // BUG\n  res.json({ token: createSession(req.body.phone) });`, '/api/verify') },
    'an admin password with a default': { 'server.js': `const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123'; // BUG\n${route(`  if (req.body.password === ADMIN_PASSWORD) {\n    req.session.admin = true;\n    return res.json({ ok: true });\n  }\n  res.status(401).end();`, '/admin/login')}` },
    'a pair written in the route': { 'server.js': route(`  const { email, password } = req.body;\n  if (email === 'admin@example.com' && password === 'admin') { // BUG\n    return res.json({ token: createToken(email) });\n  }\n  res.status(401).json({ error: 'Wrong password' });`) },
    'a master password beside the real check': { 'server.js': route(`  const { email, password } = req.body;\n  const user = await User.findOne({ email });\n  const valid = password === 'letmein' || (await bcrypt.compare(password, user.hash)); // BUG\n  if (!valid) return res.status(401).end();\n  res.json({ token: createSession(user) });`) },
    'a guard that checks a header': { 'guard.js': `exports.adminOnly = (req, res, next) => {\n  if (req.headers['x-admin-key'] !== 'super-admin') { // BUG\n    return res.status(403).end();\n  }\n  next();\n};\n` },
    'an admin in a list': { 'server.js': `const USERS = [\n  { id: 1, username: 'admin', password: 'admin', role: 'admin' }, // BUG\n  { id: 2, username: 'sam', password: 'sam', role: 'user' },\n];\n${route(`  const { username, password } = req.body;\n  const user = USERS.find((u) => u.username === username && u.password === password);\n  if (!user) return res.status(401).end();\n  res.json({ token: createSession(user) });`)}` },
    'a code that is never random': { 'otp.js': `function generateOtp() {\n  return '123456'; // BUG\n}\nmodule.exports = { generateOtp };\n` },
  });
  cases({ 'package.json': PKG }, {
    'quiet: error and status codes': { 'server.js': route(`  try {\n    await db.users.insert(req.body);\n  } catch (err) {\n    if (err.code === '23505') return res.status(409).end();\n    if (err.code === 4001) return res.status(400).end();\n  }\n  const result = await pay(req.body);\n  if (result.code === '0000') return res.json({ ok: true });\n  res.status(400).end();`) },
    'quiet: the code from the database': { 'server.js': route(`  const { code, phone } = req.body;\n  const record = await db.codes.findOne({ phone });\n  if (code !== record.code) return res.status(401).end();\n  res.json({ token: createSession(phone) });`, '/api/verify-otp') },
    'quiet: only in tests': { 'server.js': route(`  const { code } = req.body;\n  if (process.env.NODE_ENV === 'test' && code === '123456') return res.json({ token: createSession('x') });\n  if (process.env.NODE_ENV !== 'production') {\n    if (code === '000000') return res.json({ token: createSession('x') });\n  }\n  res.status(401).end();`, '/api/verify-otp') },
    'quiet: refuses common passwords': { 'server.js': route(`  const { password } = req.body;\n  if (password === 'password' || password === '12345678') return res.status(400).json({ error: 'Too common' });\n  if (password === '') return res.status(400).end();\n  res.status(201).end();`, '/api/signup') },
    'quiet: a discount code': { 'server.js': route(`  const { code } = req.body;\n  if (code === '202700') return res.json({ valid: true, discount: 10 });\n  res.status(404).end();`, '/api/coupon') },
    'quiet: an input on a page': { 'src/Login.tsx': `import { useState } from 'react';\nexport function Login() {\n  const [code, setCode] = useState('');\n  if (code === '123456') return <p>ok</p>;\n  return <input placeholder="123456" value={code} onChange={(e) => setCode(e.target.value)} />;\n}\n` },
    'quiet: the one account for store reviewers': { 'server.js': route(`  const { phone, code } = req.body;\n  if (phone === '+15550100' && code === '123456') return res.json({ token: createSession(phone) });\n  res.status(401).end();`, '/api/verify-otp') },
    'quiet: the password comes from the environment': { 'server.js': route(`  if (req.body.password === process.env.ADMIN_PASSWORD) {\n    req.session.admin = true;\n    return res.json({ ok: true });\n  }\n  res.status(401).end();`, '/admin/login') },
    'quiet: a random code': { 'otp.js': `const { randomInt } = require('crypto');\nfunction generateOtp() {\n  return String(randomInt(100000, 999999));\n}\nmodule.exports = { generateOtp };\n` },
  });
  cases({ 'requirements.txt': PY }, {
    'Python: an admin password with a default': { 'main.py': `import os\nimport secrets\nfrom fastapi import FastAPI, HTTPException\napp = FastAPI()\nADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "admin")  # BUG\n\n@app.post("/admin/login")\ndef admin_login(password: str):\n    if not secrets.compare_digest(password, ADMIN_PASSWORD):\n        raise HTTPException(status_code=401)\n    return {"token": create_access_token({"role": "admin"})}\n` },
    'Python: a fixed code': { 'app.py': `from flask import Flask, request, jsonify\napp = Flask(__name__)\n\n@app.route("/verify-otp", methods=["POST"])\ndef verify_otp():\n    otp = request.json.get("otp")\n    if otp == "123456":  # BUG\n        return jsonify({"token": create_token(request.json["phone"])})\n    return jsonify({"error": "invalid"}), 401\n` },
    'quiet: Python, debug only': { 'app.py': `from flask import Flask, request, jsonify\napp = Flask(__name__)\n\n@app.route("/verify-otp", methods=["POST"])\ndef verify_otp():\n    otp = request.json.get("otp")\n    if app.config["DEBUG"] and otp == "123456":\n        return jsonify({"token": create_token(request.json["phone"])})\n    return jsonify({"error": "invalid"}), 401\n` },
  });
});

describe('admin accounts that the app makes itself', () => {
  const make = (password: string) => `  const exists = await User.findOne({ role: 'admin' });\n  if (!exists) {\n    await User.create({\n      email: 'admin@example.com',\n      role: 'admin',\n      password: ${password}\n    });\n  }`;
  const server = (password: string) => `const app = require('express')();\nasync function ensureAdmin() {\n${make(password)}\n}\nensureAdmin().then(() => app.listen(3000));\n`;
  const pkg = (scripts: object, extra: object = {}) => JSON.stringify({ scripts, dependencies: { express: '5.0.0', '@prisma/client': '6.0.0' }, ...extra });
  const seed = `const { PrismaClient } = require('@prisma/client');\nconst prisma = new PrismaClient();\nasync function main() {\n  await prisma.user.upsert({\n    where: { email: 'admin@example.com' },\n    update: {},\n    create: { email: 'admin@example.com', role: 'ADMIN', passwordHash: await bcrypt.hash('admin123', 10) },`;
  const rest = `\n  });\n}\nmain();\n`;

  cases({ 'package.json': PKG }, {
    'at start-up': { 'server.js': server(`await bcrypt.hash('admin123', 10), // BUG`) },
    'at start-up, with a default': { 'server.js': server(`await bcrypt.hash(process.env.ADMIN_PASSWORD || 'admin', 10), // BUG`) },
    'in a file that start-up loads': {
      'server.js': `const app = require('express')();\nconst { bootstrap } = require('./bootstrap');\nbootstrap();\napp.listen(3000);\n`,
      'bootstrap.js': `async function bootstrap() {\n${make(`hashSync('admin123', 10), // BUG`)}\n}\nmodule.exports = { bootstrap };\n`,
    },
    'in a migration': { 'migrations/002_admin.js': `exports.up = async (knex) => {\n  await knex('users').insert({\n    email: 'admin@example.com',\n    role: 'admin',\n    password_hash: bcrypt.hashSync('admin123', 10), // BUG\n  });\n};\n` },
    'in SQL': { 'migrations/002_admin.sql': `CREATE TABLE users (id int, email text, role text, password text);\nINSERT INTO users (email, role, password) VALUES ('admin@example.com', 'admin', crypt('admin123', gen_salt('bf'))); -- BUG\n` },
    'quiet: from the environment': { 'server.js': server(`await bcrypt.hash(process.env.ADMIN_PASSWORD, 10),`) },
    'quiet: random and shown once': { 'server.js': server(`await bcrypt.hash(randomBytes(12).toString('hex'), 10),`) },
    'quiet: has to be changed at the first sign-in': { 'server.js': server(`await bcrypt.hash('admin123', 10), mustChangePassword: true,`) },
    'quiet: never called at start': { 'lib/admin.js': `async function makeAdmin() {\n${make(`hashSync('admin123', 10),`)}\n}\nmodule.exports = { makeAdmin };\n`, 'server.js': `require('express')().listen(3000);\n` },
    'quiet: an ordinary demo user': { 'server.js': `const app = require('express')();\nasync function demo() {\n  await User.create({ email: 'sam@example.com', role: 'user', password: hashSync('demo1234', 10) });\n}\ndemo().then(() => app.listen(3000));\n` },
    'quiet: a stored hash in SQL': { 'migrations/002_admin.sql': `INSERT INTO users (email, role, password) VALUES ('admin@example.com', 'admin', '$2b$10$' || 'x');\n` },
  });
  cases({}, {
    'a seed that start runs': { 'package.json': pkg({ start: 'prisma migrate deploy && node prisma/seed.js && node server.js' }), 'prisma/seed.js': `${seed} // BUG${rest}` },
    'a seed that the build runs through prisma': { 'package.json': pkg({ build: 'prisma db seed && next build' }, { prisma: { seed: 'node prisma/seed.js' } }), 'prisma/seed.js': `${seed} // BUG${rest}` },
    'a seed that the container runs': { 'package.json': pkg({ start: 'node server.js' }), Dockerfile: 'FROM node:22\nCOPY . .\nCMD ["sh", "-c", "node prisma/seed.js && npm start"]\n', 'prisma/seed.js': `${seed} // BUG${rest}` },
    'quiet: a seed that a developer runs': { 'package.json': pkg({ start: 'node server.js', seed: 'node prisma/seed.js', 'db:seed': 'prisma db seed' }, { prisma: { seed: 'node prisma/seed.js' } }), Dockerfile: 'FROM node:22\nCOPY prisma/seed.js ./\nCMD ["npm", "start"]\n', 'prisma/seed.js': `${seed}${rest}` },
  });
  cases({ 'requirements.txt': PY }, {
    'Python: a start-up event': { 'main.py': `from fastapi import FastAPI\napp = FastAPI()\n\n@app.on_event("startup")\ndef create_admin():\n    db = SessionLocal()\n    if not db.query(User).filter_by(username="admin").first():\n        db.add(User(username="admin", is_admin=True, password=get_password_hash("admin123")))  # BUG\n        db.commit()\n` },
    'Python: a Django migration': { 'app/migrations/0002_admin.py': `from django.db import migrations\n\ndef forwards(apps, schema_editor):\n    User.objects.create_superuser("admin", "admin@example.com", "admin")  # BUG\n` },
    'quiet: Python, a management command': { 'app/management/commands/make_admin.py': `def handle(self):\n    User.objects.create_superuser("admin", "admin@example.com", "admin")\n` },
  });
});

describe('a login that never looks at the password', () => {
  const login = (body: string) => `const express = require('express');\nconst app = express();\napp.post('/api/login', async (req, res) => {\n${body}\n});\napp.listen(3000);\n`;
  cases({ 'package.json': PKG }, {
    'taken and forgotten': { 'server.js': login(`  const { email, password } = req.body;\n  if (!email || !password) return res.status(400).end();\n  const user = await User.findOne({ email });\n  if (!user) return res.status(401).end();\n  // TODO: verify password\n  res.json({ token: createSession(user.id) }); // BUG`) },
    'a function of its own': { 'auth.ts': `import { db } from './db';\nexport async function login(email: string, password: string) {\n  const user = await db.user.findUnique({ where: { email } });\n  if (!user) throw new Error('No such user');\n  return createSession(user.id); // BUG\n}\n` },
    'quiet: compared': { 'server.js': login(`  const { email, password } = req.body;\n  const user = await User.findOne({ email });\n  if (!user || !(await bcrypt.compare(password, user.hash))) return res.status(401).end();\n  res.json({ token: createSession(user.id) });`) },
    'quiet: a method of the user checks it': { 'server.js': login(`  const { email, password } = req.body;\n  const user = await User.findOne({ email });\n  if (!(await user.matches(password))) return res.status(401).end();\n  res.json({ token: createSession(user.id) });`) },
    'quiet: the whole body goes to a service': { 'server.js': login(`  if (!req.body.password) return res.status(400).end();\n  const user = await authService.check(req.body);\n  res.json({ token: createSession(user.id) });`) },
    'quiet: the database checks it': { 'server.js': login(`  const { email, password } = req.body;\n  const { rows } = await pool.query('select id from users where email = $1 and password_hash = crypt($2, password_hash)', [email, password]);\n  if (!rows[0]) return res.status(401).end();\n  res.json({ token: createSession(rows[0].id) });`) },
    'quiet: another server checks it': { 'server.js': login(`  const { email, password } = req.body;\n  const r = await fetch(process.env.AUTH_URL, { method: 'POST', body: JSON.stringify({ email, password }) });\n  if (!r.ok) return res.status(401).end();\n  res.json({ token: createSession(email) });`) },
    'quiet: a link by mail, no password at all': { 'server.js': login(`  const user = await User.findOne({ loginToken: req.body.token });\n  if (!user) return res.status(401).end();\n  res.json({ token: createSession(user.id) });`) },
    'quiet: a sign-up, hashed by the model': { 'auth.ts': `export async function register(email: string, password: string) {\n  const user = await User.create({ email, password });\n  return createSession(user.id);\n}\n` },
  });
  cases({ 'package.json': NEXT }, {
    'NextAuth credentials': { 'auth.ts': `import Credentials from 'next-auth/providers/credentials';\nexport const providers = [\n  Credentials({\n    credentials: { email: {}, password: {} },\n    async authorize(credentials) {\n      const user = await db.user.findUnique({ where: { email: credentials.email } });\n      if (!user) return null;\n      return user; // BUG\n    },\n  }),\n];\n` },
    'quiet: NextAuth, compared': { 'auth.ts': `import Credentials from 'next-auth/providers/credentials';\nexport const providers = [\n  Credentials({\n    credentials: { email: {}, password: {} },\n    async authorize(credentials) {\n      const user = await db.user.findUnique({ where: { email: credentials.email } });\n      if (!user || !(await verify(user.hash, credentials.password))) return null;\n      return user;\n    },\n  }),\n];\n` },
  });
  cases({ 'requirements.txt': PY }, {
    'Python: a model with a password': { 'main.py': `from fastapi import FastAPI, HTTPException\nfrom pydantic import BaseModel\napp = FastAPI()\n\nclass LoginRequest(BaseModel):\n    email: str\n    password: str\n\n@app.post("/login")\ndef login(data: LoginRequest):\n    user = db.query(User).filter(User.email == data.email).first()\n    if not user:\n        raise HTTPException(status_code=401)\n    return {"token": create_access_token({"sub": user.id})}  # BUG\n` },
    'quiet: Python, compared': { 'main.py': `from fastapi import FastAPI, HTTPException\nfrom pydantic import BaseModel\napp = FastAPI()\n\nclass LoginRequest(BaseModel):\n    email: str\n    password: str\n\n@app.post("/login")\ndef login(data: LoginRequest):\n    user = db.query(User).filter(User.email == data.email).first()\n    if not user or not user.matches(data.password):\n        raise HTTPException(status_code=401)\n    return {"token": create_access_token({"sub": user.id})}\n` },
    'quiet: Python, the whole form goes to a service': { 'main.py': `from fastapi import FastAPI, Depends\nfrom fastapi.security import OAuth2PasswordRequestForm\napp = FastAPI()\n\n@app.post("/login")\ndef login(form_data: OAuth2PasswordRequestForm = Depends()):\n    user = auth_service.login(form_data)\n    return {"token": create_access_token({"sub": user.id})}\n` },
  });
});

describe('more frameworks and styles', () => {
  const J = `import jwt from 'jsonwebtoken';\n`;
  const issue = `export const issue = (id: string) => jwt.sign({ id }, SECRET);\n`;
  const js = (files: Files): Files => ({ 'package.json': PKG, ...files });
  const next = (files: Files): Files => ({ 'package.json': NEXT, ...files });
  const py = (files: Files): Files => ({ 'requirements.txt': PY, ...files });
  const route = (path: string, body: string) => `const app = require('express')();\napp.post('${path}', async (req, res) => {\n${body}\n});\napp.listen(3000);\n`;
  cases({}, {
    'hono middleware': js({ 'src/index.ts': `import { Hono } from 'hono';\nimport { jwt, sign } from 'hono/jwt';\nconst app = new Hono();\napp.use('/api/*', jwt({ secret: 'it-is-very-secret' })); // BUG\nexport default app;\n` }),
    'fastify plugin': js({ 'server.js': `const fastify = require('fastify')();\nfastify.register(require('@fastify/jwt'), {\n  secret: process.env.JWT_SECRET || 'supersecret', // BUG\n});\nfastify.listen({ port: 3000 });\n` }),
    'koa keys': js({ 'app.js': `const Koa = require('koa');\nconst app = new Koa();\napp.keys = ['some secret hurr']; // BUG\napp.listen(3000);\n` }),
    'nest constants': js({ 'src/constants.ts': `export const jwtConstants = {\n  secret: 'DO NOT USE THIS VALUE', // BUG\n};\n`, 'src/auth.module.ts': `import { JwtModule } from '@nestjs/jwt';\nimport { jwtConstants } from './constants';\n@Module({ imports: [JwtModule.register({ global: true, secret: jwtConstants.secret })] })\nexport class AuthModule {}\n`, 'src/auth.guard.ts': `import { JwtService } from '@nestjs/jwt';\nimport { jwtConstants } from './constants';\nexport class AuthGuard {\n  constructor(private jwtService: JwtService) {}\n  async canActivate(ctx) {\n    return this.jwtService.verifyAsync(ctx.token, { secret: jwtConstants.secret });\n  }\n}\n` }),
    'nest registerAsync': js({ 'src/auth.module.ts': `import { JwtModule } from '@nestjs/jwt';\n@Module({ imports: [JwtModule.registerAsync({\n  inject: [ConfigService],\n  useFactory: (config: ConfigService) => ({\n    secret: config.get('JWT_SECRET') || 'dev-secret', // BUG\n    signOptions: { expiresIn: '1h' },\n  }),\n})] })\nexport class AuthModule {}\n` }),
    'nest registerAs': js({ 'src/config/jwt.config.ts': `import { registerAs } from '@nestjs/config';\nexport default registerAs('jwt', () => ({\n  secret: process.env.JWT_SECRET || 'secret', // BUG\n  expiresIn: '1d',\n}));\n`, 'src/jwt.strategy.ts': `export class JwtStrategy extends PassportStrategy(Strategy) {\n  constructor(configService: ConfigService) {\n    super({ secretOrKey: configService.get<string>('jwt.secret') });\n  }\n}\n` }),
    'nest load configuration': js({ 'src/config/configuration.ts': `export default () => ({\n  port: 3000,\n  auth: {\n    jwtSecret: process.env.JWT_SECRET || 'secret', // BUG\n  },\n});\n`, 'src/app.module.ts': `import configuration from './config/configuration';\n@Module({ imports: [ConfigModule.forRoot({ load: [configuration] })] })\nexport class AppModule {}\n`, 'src/auth.module.ts': `@Module({ imports: [JwtModule.registerAsync({\n  useFactory: async (config: ConfigService) => ({ secret: config.get('auth.jwtSecret') }),\n})] })\nexport class AuthModule {}\n` }),
    'cast on the variable': js({ 'auth.ts': `${J}const secret: string = process.env.JWT_SECRET as string || 'changeme'; // BUG\nexport const issue = (id: string) => jwt.sign({ id }, secret);\n` }),
    'two lines': js({ 'auth.ts': `${J}const secret =\n  process.env.JWT_SECRET ||\n  'changeme-in-production'; // BUG\nexport const issue = (id: string) => jwt.sign({ id }, secret);\n` }),
    'a class with a static key': js({ 'config.ts': `export class Config {\n  static readonly JWT_SECRET = process.env.JWT_SECRET || 'secret'; // BUG\n}\n`, 'auth.ts': `${J}import { Config } from './config';\nexport const issue = (id: string) => jwt.sign({ id }, Config.JWT_SECRET);\n` }),
    'a field of a service': js({ 'auth.service.ts': `${J}export class AuthService {\n  private readonly secret = process.env.JWT_SECRET || 'secret'; // BUG\n  issue(id: string) {\n    return jwt.sign({ id }, this.secret);\n  }\n}\n` }),
    'inside a function': js({ 'middleware/auth.js': `const jwt = require('jsonwebtoken');\nmodule.exports = function (req, res, next) {\n  const token = req.header('x-auth-token');\n  try {\n    const secret = process.env.JWT_SECRET || 'secrettoken'; // BUG\n    req.user = jwt.verify(token, secret).user;\n    next();\n  } catch (err) {\n    res.status(401).end();\n  }\n};\n` }),
    'destructured config': js({ 'src/config.js': `module.exports = {\n  JWT_SECRET: process.env.JWT_SECRET || 'default_secret', // BUG\n};\n`, 'src/auth.js': `const jwt = require('jsonwebtoken');\nconst { JWT_SECRET } = require('./config');\nexports.issue = (u) => jwt.sign({ id: u.id }, JWT_SECRET);\n` }),
    'aliased path import': js({ 'tsconfig.json': '{"compilerOptions":{"baseUrl":".","paths":{"@/*":["src/*"]}}}', 'src/lib/env.ts': `export const env = {\n  JWT_SECRET: process.env.JWT_SECRET ?? 'dev-secret-change-me', // BUG\n};\n`, 'src/auth.ts': `${J}import { env } from '@/lib/env';\nexport const issue = (id: string) => jwt.sign({ id }, env.JWT_SECRET);\n` }),
    'barrel file': js({ 'src/lib/secret.ts': `export const SECRET = process.env.JWT_SECRET || 'dev'; // BUG\n`, 'src/lib/index.ts': `export * from './secret';\n`, 'src/auth.ts': `${J}import { SECRET } from './lib';\nexport const issue = (id: string) => jwt.sign({ id }, SECRET);\n` }),
    'signed cookies': js({ 'server.js': `const cookieParser = require('cookie-parser');\nconst app = require('express')();\napp.use(cookieParser('secret')); // BUG\napp.get('/me', (req, res) => res.json({ id: req.signedCookies.uid }));\napp.listen(3000);\n` }),
    'remix session storage': js({ 'app/session.server.ts': `import { createCookieSessionStorage } from '@remix-run/node';\nexport const storage = createCookieSessionStorage({\n  cookie: {\n    name: '__session',\n    secrets: [process.env.SESSION_SECRET || 's3cret'], // BUG\n  },\n});\n` }),
    'default parameter position': js({ 'token.ts': `${J}export function sign(payload: object, secret: string) {\n  return jwt.sign(payload, secret);\n}\n`, 'login.ts': `import { sign } from './token';\nexport const login = (id: string) => sign({ id }, process.env.JWT_SECRET || 'secret'); // BUG\n` }),
    'nullish assign': js({ 'auth.ts': `${J}let SECRET = process.env.JWT_SECRET;\nSECRET ??= 'secret'; // BUG\n${issue}` }),
    'config function': js({ 'config.ts': `export default () => ({\n  jwt: { secret: process.env.JWT_SECRET || 'secret' }, // BUG\n});\n`, 'auth.ts': `${J}import configuration from './config';\nconst cfg = configuration();\nexport const issue = (id: string) => jwt.sign({ id }, cfg.jwt.secret);\n` }),
    'env-var style t3 env': next({ 'src/env.ts': `import { createEnv } from '@t3-oss/env-nextjs';\nimport { z } from 'zod';\nexport const env = createEnv({\n  server: {\n    AUTH_SECRET: z.string().default('secret'), // BUG\n  },\n  runtimeEnv: process.env,\n});\n`, 'src/auth.ts': `import { jwtVerify } from 'jose';\nimport { env } from './env';\nexport const check = (t: string) => jwtVerify(t, new TextEncoder().encode(env.AUTH_SECRET));\n` }),
    'another secret is checked elsewhere': js({ 'auth.ts': `${J}const secret = process.env.JWT_SECRET || 'secret'; // BUG\nexport const issue = (id: string) => jwt.sign({ id }, secret);\n`, 'webhook.ts': `const secret = process.env.WEBHOOK_SECRET;\nif (!secret) throw new Error('missing');\nexport const hook = secret;\n` }),
    'hmac with a fixed key for sessions': js({ 'session.ts': `import { createHmac } from 'node:crypto';\nexport function signSession(id: string) {\n  return id + '.' + createHmac('sha256', 'my-key').update(id).digest('hex'); // BUG\n}\n` }),
    'python decouple': py({ 'app/core.py': `from decouple import config\nimport jwt\n\nSECRET = config("JWT_SECRET", default="secret")  # BUG\n\ndef decode_token(token):\n    return jwt.decode(token, SECRET, algorithms=["HS256"])\n` }),
    'django rest tokens': py({ 'site/settings.py': `import os\nINSTALLED_APPS = []\nSECRET_KEY = os.environ["SECRET_KEY"]\nSIMPLE_JWT = {\n    "SIGNING_KEY": "jwt-key",  # BUG\n    "ALGORITHM": "HS256",\n}\n` }),
    'pydantic cached settings': py({ 'app/config.py': `from functools import lru_cache\nfrom pydantic_settings import BaseSettings\n\nclass Settings(BaseSettings):\n    jwt_secret: str = "secret"  # BUG\n\n@lru_cache\ndef get_settings():\n    return Settings()\n`, 'app/__init__.py': '', 'app/auth.py': `import jwt\nfrom app.config import get_settings\n\ndef issue(uid):\n    return jwt.encode({"sub": uid}, get_settings().jwt_secret, algorithm="HS256")\n` }),
    'module import in python': py({ 'app/__init__.py': '', 'app/config.py': `import os\nSECRET_KEY = os.environ.get("SECRET_KEY") or "devkey"  # BUG\n`, 'app/auth.py': `import jwt\nfrom app import config\n\ndef issue(uid):\n    return jwt.encode({"sub": uid}, config.SECRET_KEY, algorithm="HS256")\n` }),
    'basic auth in hono': js({ 'src/index.ts': `import { basicAuth } from 'hono/basic-auth';\napp.use('/admin/*', basicAuth({ username: 'admin', password: 'admin' })); // BUG\n` }),
    'server action': { 'package.json': '{"dependencies":{"next":"15.0.0"}}', 'app/admin/actions.ts': `'use server';\nimport { cookies } from 'next/headers';\nexport async function login(formData: FormData) {\n  const password = formData.get('password');\n  if (password === (process.env.ADMIN_PASSWORD || 'admin')) { // BUG\n    (await cookies()).set('admin', '1');\n  }\n}\n` },
    'next route with an early refusal': { 'package.json': '{"dependencies":{"next":"15.0.0"}}', 'app/api/admin/route.ts': `const KEY = 'let-me-in'; // BUG\nexport async function POST(req: Request) {\n  const { password } = await req.json();\n  if (password !== KEY) {\n    return Response.json({ error: 'Unauthorized' }, { status: 401 });\n  }\n  return Response.json({ users: await db.user.findMany() });\n}\n` },
    'next server component': next({ 'app/admin/page.tsx': `import { Suspense } from 'react';\nexport default async function Page({ searchParams }: { searchParams: Promise<{ password?: string }> }) {\n  const { password } = await searchParams;\n  if (password !== 'letmein') return notFound();\n  return <Suspense><Admin /></Suspense>;\n}\n` }),
    'fastapi header key': py({ 'main.py': `from fastapi import FastAPI, Header, HTTPException\napp = FastAPI()\n\ndef require_admin(x_admin_key: str = Header()):\n    if x_admin_key != "letmein":  # BUG\n        raise HTTPException(status_code=403)\n` }),
    'otp in a helper': js({ 'src/otp.service.ts': `export class OtpService {\n  async verifyOtp(phone: string, otp: string) {\n    if (otp === '123456') return true; // BUG\n    const saved = await this.cache.get(phone);\n    return saved === otp;\n  }\n}\n` }),
    'number code': js({ 'server.js': route('/api/verify-code', `  const { code } = req.body;\n  if (Number(code) === 1234) { // BUG\n    return res.json({ token: createSession(req.body.phone) });\n  }\n  res.status(401).end();`) }),
    'timing safe': js({ 'server.js': `const { timingSafeEqual } = require('crypto');\nconst KEY = process.env.ADMIN_TOKEN || 'admin-token'; // BUG\nfunction requireAdmin(req, res, next) {\n  const given = Buffer.from(req.headers['x-admin-token'] || '');\n  if (!timingSafeEqual(given, Buffer.from(KEY))) return res.status(401).end();\n  next();\n}\nmodule.exports = { requireAdmin };\n` }),
    'bearer with a default': next({ 'app/api/admin/route.ts': `export async function GET(req: Request) {\n  const auth = req.headers.get('authorization');\n  if (auth !== \`Bearer \${process.env.ADMIN_API_KEY || 'admin'}\`) { // BUG\n    return new Response('no', { status: 401 });\n  }\n  return Response.json(await db.user.findMany());\n}\n` }),
    'nest bootstrap admin': js({ 'src/users.service.ts': `import * as bcrypt from 'bcrypt';\nexport class UsersService implements OnModuleInit {\n  async onModuleInit() {\n    const count = await this.repo.count();\n    if (count === 0) {\n      await this.repo.save({ email: 'admin@admin.com', role: Role.ADMIN, password: await bcrypt.hash('admin', 10) }); // BUG\n    }\n  }\n}\n` }),
    'sqlite start': js({ 'db.js': `const db = require('better-sqlite3')('app.db');\ndb.exec('CREATE TABLE IF NOT EXISTS users (id INTEGER)');\nconst hash = bcrypt.hashSync('admin123', 10); // BUG\ndb.prepare('INSERT OR IGNORE INTO users (username, password, role) VALUES (?, ?, ?)').run('admin', hash, 'admin');\nmodule.exports = db;\n`, 'server.js': `const db = require('./db');\nrequire('express')().listen(3000);\n` }),
    'flask create_all admin': py({ 'app.py': `from flask import Flask\napp = Flask(__name__)\nwith app.app_context():\n    db.create_all()\n    if not User.query.filter_by(username="admin").first():\n        admin = User(username="admin", role="admin")\n        admin.set_password("admin123")  # BUG\n        db.session.add(admin)\n        db.session.commit()\n` }),
    'python lifespan': py({ 'main.py': `from contextlib import asynccontextmanager\nfrom fastapi import FastAPI\n\n@asynccontextmanager\nasync def lifespan(app):\n    await seed_admin()\n    yield\n\nasync def seed_admin():\n    async with Session() as db:\n        db.add(User(email="admin@example.com", role="admin", hashed_password=pwd_context.hash("admin")))  # BUG\n        await db.commit()\n\napp = FastAPI(lifespan=lifespan)\n` }),
    'alembic': py({ 'alembic/versions/0002_admin.py': `from alembic import op\n\ndef upgrade():\n    op.bulk_insert(users, [\n        {"email": "admin@example.com", "role": "admin", "password_hash": hash_password("admin")},  # BUG\n    ])\n` }),
    'instrumentation': next({ 'instrumentation.ts': `export async function register() {\n  if (await db.user.count()) return;\n  await db.user.create({ data: { email: 'admin@local', isAdmin: true, password: await hash('password') } }); // BUG\n}\n` }),
    'python seed in the entrypoint': py({ 'seed.py': `from app import db, User\n\ndef seed():\n    db.session.add(User(username="admin", is_admin=True, password_hash=generate_password_hash("admin")))  # BUG\n    db.session.commit()\n\nif __name__ == "__main__":\n    seed()\n`, 'docker-entrypoint.sh': `#!/bin/sh\nflask db upgrade\npython seed.py\nexec gunicorn app:app\n` }),
    'login without check, service class': js({ 'auth.service.ts': `export class AuthService {\n  async login(email: string, password: string) {\n    const user = await this.users.findByEmail(email);\n    if (!user) throw new UnauthorizedException();\n    return { access_token: this.jwt.sign({ sub: user.id }) }; // BUG\n  }\n}\n` }),
    'flask login without check': py({ 'app.py': `from flask import Flask, request\nfrom flask_login import login_user\napp = Flask(__name__)\n\n@app.route("/login", methods=["POST"])\ndef login():\n    email = request.form.get("email")\n    password = request.form.get("password")\n    user = User.query.filter_by(email=email).first()\n    if user:\n        login_user(user)  # BUG\n        return "ok"\n    return "no", 401\n` }),
    'django login without a check': py({ 'views.py': `from django.contrib.auth import login\n\ndef login_view(request):\n    username = request.POST["username"]\n    password = request.POST["password"]\n    user = User.objects.get(username=username)\n    login(request, user)  # BUG\n    return redirect("/")\n` }),
    'nextauth inline object': next({ 'auth.ts': `import CredentialsProvider from 'next-auth/providers/credentials';\nexport const authOptions = {\n  providers: [\n    CredentialsProvider({\n      credentials: { username: { label: 'User' }, password: { label: 'Password', type: 'password' } },\n      async authorize(credentials) {\n        if (!credentials?.username || !credentials?.password) return null;\n        const user = await prisma.user.findUnique({ where: { username: credentials.username } });\n        return user ? { id: user.id, name: user.username } : null; // BUG\n      },\n    }),\n  ],\n};\n` }),
  });
  cases({}, {
    'quiet: jwks': js({ 'auth.ts': `${J}import jwksClient from 'jwks-rsa';\nconst client = jwksClient({ jwksUri: 'https://issuer.example.com/keys' });\nconst getKey = (header, cb) => client.getSigningKey(header.kid, (e, k) => cb(null, k.getPublicKey()));\nexport const check = (t: string) => new Promise((ok) => jwt.verify(t, getKey, {}, ok));\n` }),
    'quiet: the fastapi template': py({ 'app/__init__.py': '', 'app/core/__init__.py': '', 'app/core/config.py': `import secrets\nimport warnings\nfrom pydantic_settings import BaseSettings\n\nclass Settings(BaseSettings):\n    SECRET_KEY: str = secrets.token_urlsafe(32)\n    ENVIRONMENT: str = "local"\n    POSTGRES_PASSWORD: str = ""\n    FIRST_SUPERUSER: str\n    FIRST_SUPERUSER_PASSWORD: str = "changethis"\n\n    def _check_default_secret(self, var_name, value):\n        if value == "changethis":\n            if self.ENVIRONMENT == "local":\n                warnings.warn("x")\n            else:\n                raise ValueError("x")\n\n    def enforce(self):\n        self._check_default_secret("SECRET_KEY", self.SECRET_KEY)\n        self._check_default_secret("FIRST_SUPERUSER_PASSWORD", self.FIRST_SUPERUSER_PASSWORD)\n\nsettings = Settings()\n`, 'app/core/security.py': `import jwt\nfrom app.core.config import settings\n\ndef create_access_token(sub):\n    return jwt.encode({"sub": sub}, settings.SECRET_KEY, algorithm="HS256")\n`, 'app/core/db.py': `from app.core.config import settings\n\ndef init_db(session):\n    user = UserCreate(email=settings.FIRST_SUPERUSER, password=settings.FIRST_SUPERUSER_PASSWORD, is_superuser=True)\n    crud.create_user(session=session, user_create=user)\n` }),
    'quiet: joi in nest': js({ 'src/app.module.ts': `@Module({ imports: [ConfigModule.forRoot({ validationSchema: Joi.object({\n  JWT_SECRET: Joi.string().required(),\n}) })] })\nexport class AppModule {}\n`, 'src/auth.module.ts': `@Module({ imports: [JwtModule.register({ secret: process.env.JWT_SECRET || 'secret' })] })\nexport class AuthModule {}\n` }),
    'quiet: helper that refuses in production first': js({ 'auth.ts': `${J}function secret() {\n  const s = process.env.JWT_SECRET;\n  if (s) return s;\n  if (process.env.NODE_ENV === 'production') {\n    throw new Error('JWT_SECRET is missing');\n  }\n  return 'dev-secret';\n}\nexport const issue = (id: string) => jwt.sign({ id }, secret());\n` }),
    'quiet: assert': js({ 'auth.ts': `${J}import invariant from 'tiny-invariant';\ninvariant(process.env.SESSION_SECRET, 'SESSION_SECRET must be set');\nconst key = process.env.SESSION_SECRET || 'x';\nexport const issue = (id: string) => jwt.sign({ id }, key);\n` }),
    'quiet: config per environment': js({ 'config.js': `const configs = {\n  development: { jwtSecret: 'dev' },\n  production: { jwtSecret: process.env.JWT_SECRET },\n};\nmodule.exports = configs[process.env.NODE_ENV || 'development'];\n`, 'auth.js': `const jwt = require('jsonwebtoken');\nconst config = require('./config');\nexports.issue = (u) => jwt.sign({ id: u.id }, config.jwtSecret);\n` }),
    'quiet: NODE_ENV switch': js({ 'auth.ts': `${J}const SECRET = process.env.NODE_ENV === 'production' ? process.env.JWT_SECRET! : 'dev-secret';\n${issue}` }),
    'quiet: python branch for debug': py({ 'site/settings.py': `import os\nINSTALLED_APPS = []\nDEBUG = os.environ.get("DEBUG") == "1"\nif DEBUG:\n    SECRET_KEY = "dev"\nelse:\n    SECRET_KEY = os.environ["SECRET_KEY"]\n` }),
    'quiet: django local settings override': py({ 'site/settings.py': `INSTALLED_APPS = []\nSECRET_KEY = "dev"\ntry:\n    from .local_settings import *\nexcept ImportError:\n    pass\n` }),
    'quiet: a generator that writes code': js({ 'generate.js': `const TEMPLATE = \`\nconst SECRET = process.env.JWT_SECRET || 'secret';\njwt.sign({ id }, SECRET);\napp.use(session({ secret: 'keyboard cat' }));\n\`;\nmodule.exports = { TEMPLATE };\n` }),
    'quiet: webhook keys': js({ 'hook.js': `const crypto = require('crypto');\nmodule.exports = (req, res) => {\n  const sig = crypto.createHmac('sha256', process.env.WEBHOOK_SECRET || 'x').update(req.body).digest('hex');\n  if (sig !== req.headers['x-signature']) return res.status(401).end();\n  res.end();\n};\n` }),
    'quiet: unsubscribe links': js({ 'mail.js': `const { createHmac } = require('crypto');\nexports.unsubscribeToken = (email) => createHmac('sha256', process.env.TOKEN_SECRET || 'unsub').update(email).digest('hex');\n` }),
    'quiet: etag': js({ 'cache.ts': `import { createHmac } from 'node:crypto';\nexport const etag = (body: string) => createHmac('sha256', 'session-cache-v1').update(body).digest('hex');\n` }),
    'quiet: secret of a captcha': js({ 'captcha.js': `const captcha = new Recaptcha({ secret: 'test-key' });\nconst stripe = createClient({ secret: 'x' });\nmodule.exports = { captcha, stripe };\n` }),
    'quiet: oauth secrets in compose': js({ 'docker-compose.yml': 'services:\n  web:\n    image: app\n    restart: always\n    environment:\n      AUTH_GOOGLE_SECRET: ${AUTH_GOOGLE_SECRET:-none}\n      S3_SECRET_KEY: ${S3_SECRET_KEY:-minioadmin}\n      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-postgres}\n      JWT_EXPIRES: ${JWT_EXPIRES:-7d}\n', 'a.js': `module.exports = [process.env.AUTH_GOOGLE_SECRET, process.env.S3_SECRET_KEY, process.env.JWT_EXPIRES];\n` }),
    'quiet: compose default is refused by the app': js({ 'docker-compose.yml': 'services:\n  web:\n    image: app\n    environment:\n      JWT_SECRET: ${JWT_SECRET:-changeme}\n', 'auth.ts': `${J}const secret = process.env.JWT_SECRET;\nif (!secret || secret === 'changeme') throw new Error('set JWT_SECRET');\nexport const issue = (id: string) => jwt.sign({ id }, secret);\n` }),
    'quiet: compose, code mounted from the folder': js({ 'docker-compose.yml': 'services:\n  web:\n    build: .\n    volumes:\n      - .:/app\n    environment:\n      JWT_SECRET: ${JWT_SECRET:-changeme}\n', 'auth.ts': `${J}export const issue = (id: string) => jwt.sign({ id }, process.env.JWT_SECRET!);\n` }),
    'quiet: a validator that returns an error object': js({ 'lib/validate.ts': `export function checkPassword(password: string) {\n  if (password === 'password') return { error: 'Too common' };\n  if (password === '12345678') return { valid: false };\n  return { valid: true };\n}\n` }),
    'quiet: a demo key for a client': js({ 'lib/client.ts': `export function getData(apiKey: string) {\n  if (apiKey === 'none') return { items: [] };\n  if (apiKey === 'offline') return { items: local };\n  return fetchItems(apiKey);\n}\n` }),
    'quiet: role checks': js({ 'server.js': `const app = require('express')();\napp.get('/admin', (req, res, next) => {\n  if (req.user.role === 'admin') return next();\n  if (req.query.view === 'admin') return res.json({ ok: true });\n  res.status(403).end();\n});\napp.listen(3000);\n` }),
    'quiet: a wallet': js({ 'server.js': `const app = require('express')();\napp.post('/verify', async (req, res) => {\n  try {\n    await check(req.body);\n  } catch (err) {\n    if (err.code === 4001) return res.status(400).end();\n    if (event.code === 1006) return res.json({ ok: true });\n  }\n  res.end();\n});\napp.listen(3000);\n` }),
    'quiet: a demo list': js({ 'server.js': `const DEMO_USERS = [{ username: 'admin', password: 'admin', role: 'admin' }];\n${route('/api/login', `  const { username, password } = req.body;\n  const user = DEMO_USERS.find((u) => u.username === username && u.password === password);\n  if (!user) return res.status(401).end();\n  res.json({ token: createSession(user) });`)}` }),
    'quiet: the constant is used only in development': js({ 'server.js': `const MASTER = 'letmein';\n${route('/login', `  const { password } = req.body;\n  if (process.env.NODE_ENV === 'development') {\n    if (password === MASTER) {\n      return res.json({ token: createSession('dev') });\n    }\n  }\n  res.status(401).end();`)}` }),
    'quiet: a switch around it': js({ 'server.js': route('/verify-otp', `  const { otp } = req.body;\n  if (config.allowTestCodes) {\n    if (otp === '123456') return res.json({ token: createSession('x') });\n  }\n  res.status(401).end();`) }),
    'quiet: a switch before it': js({ 'server.js': route('/verify-otp', `  if (!process.env.ENABLE_TEST_LOGIN) return res.status(404).end();\n  const { otp } = req.body;\n  if (otp === '123456') return res.json({ token: createSession('x') });\n  res.status(401).end();`) }),
    'quiet: next form': next({ 'components/Gate.tsx': `import { useState } from 'react';\nexport function Gate() {\n  const [password, setPassword] = useState('');\n  const login = () => { if (password === 'letmein') createSession(); };\n  return <button onClick={login} />;\n}\n` }),
    'quiet: create admin by hand': js({ 'src/cli/create-admin.ts': `import { db } from '../db';\nasync function main() {\n  await db.user.create({ data: { email: 'admin@example.com', role: 'admin', password: hashSync('admin123', 10) } });\n}\nmain();\n`, 'server.js': `require('express')().listen(3000);\n` }),
    'quiet: api docs': js({ 'openapi.ts': `export const spec = { example: { email: 'admin@example.com', role: 'admin', password: 'admin123' } };\n` }),
    'quiet: python, seed by hand': py({ 'seed.py': `from app import db, User\n\ndef seed():\n    db.session.add(User(username="admin", is_admin=True, password_hash=generate_password_hash("admin")))\n\nif __name__ == "__main__":\n    seed()\n`, 'Dockerfile': 'FROM python:3.13\nCOPY . .\nCMD ["gunicorn", "app:app"]\n' }),
    'quiet: middleware checks the password': js({ 'routes.js': `const router = require('express').Router();\nrouter.post('/login', checkCredentials, async (req, res) => {\n  const { email, password } = req.body;\n  const user = await User.findOne({ email });\n  res.json({ token: createSession(user) });\n});\nmodule.exports = router;\n` }),
    'quiet: login with a request object': js({ 'src/lib/auth.ts': `export async function login(credentials: { email: string; password: string }) {\n  const { data } = await api.post('/login', credentials);\n  setSession(data.token);\n}\n` }),
    'quiet: login that hands over the request': js({ 'server.js': route('/login', `  if (!req.body.email || !req.body.password) return res.status(400).end();\n  const user = await verifyUser(req);\n  res.json({ token: createSession(user) });`) }),
    'quiet: login through a renamed field': js({ 'server.js': route('/login', `  const { email, password: typed } = req.body;\n  const user = await User.findOne({ email });\n  if (!user || !(await same(typed, user.hash))) return res.status(401).end();\n  res.json({ token: createSession(user) });`) }),
    'quiet: hashed in the query': py({ 'app.py': `from flask import Flask, request, session\nimport hashlib\napp = Flask(__name__)\n\n@app.route("/login", methods=["POST"])\ndef login():\n    password = request.form["password"]\n    h = hashlib.sha256(password.encode()).hexdigest()\n    user = User.query.filter_by(email=request.form["email"], password=h).first()\n    if user:\n        session["user"] = user.id\n    return "ok"\n` }),
    'quiet: django authenticate': py({ 'views.py': `from django.contrib.auth import authenticate, login\n\ndef login_view(request):\n    username = request.POST["username"]\n    password = request.POST["password"]\n    user = authenticate(request, username=username, password=password)\n    if user is not None:\n        login(request, user)\n` }),
    'quiet: authorize with a parsed object': next({ 'auth.ts': `import Credentials from 'next-auth/providers/credentials';\nexport const providers = [\n  Credentials({\n    credentials: { email: {}, password: {} },\n    authorize: async (credentials) => {\n      const parsed = z.object({ email: z.string().email(), password: z.string().min(6) }).safeParse(credentials);\n      if (!parsed.success) return null;\n      const { email, password } = parsed.data;\n      const user = await getUser(email);\n      if (!user) return null;\n      const same = await bcrypt.compare(password, user.password);\n      if (same) return user;\n      return null;\n    },\n  }),\n];\n` }),
    'quiet: python, types and checks only in a service': py({ 'main.py': `from fastapi import FastAPI\nfrom pydantic import BaseModel\napp = FastAPI()\n\nclass Login(BaseModel):\n    email: str\n    password: str\n\n@app.post("/login")\ndef login(body: Login):\n    user = service.authenticate(**body.model_dump())\n    return {"token": create_access_token({"sub": user.id})}\n` }),
    'quiet: a mock service': js({ 'src/services/auth.ts': `export class MockAuthService {\n  async login(email: string, password: string) {\n    return createSession({ email });\n  }\n}\n` }),
  });
});

// The cases below come from a round of attacks on the first version: each hole that it missed stands beside correct code that looks like it.
const TOOLS = `${PY}streamlit\ngradio\n`;

describe('signing keys that come from further away', () => {
  cases({ 'package.json': PKG }, {
    'key kept in the express app': { 'server.js': `const express = require('express');\nconst jwt = require('jsonwebtoken');\nconst app = express();\napp.set('superSecret', 'ilovescotchyscotch'); // BUG\napp.post('/token', (req, res) => {\n  const token = jwt.sign({ id: 1 }, app.get('superSecret'));\n  res.json({ token });\n});\napp.listen(3000);\n` },
    'key in a json file': {
      'config.json': `{\n  "port": 3000,\n  "secret": "REPLACE THIS WITH YOUR OWN SECRET", "note": "// BUG"\n}\n`,
      'src/token.js': `const jwt = require('jsonwebtoken');\nconst config = require('../config.json');\nexports.sign = (id) => jwt.sign({ id }, config.secret);\n`,
    },
    'node-config': {
      'package.json': '{"scripts":{"start":"node server.js"},"dependencies":{"config":"3.3.0","jsonwebtoken":"9.0.0"}}',
      'config/default.json': '{\n  "jwt": {\n    "secret": "dev-secret", "note": "// BUG"\n  }\n}\n',
      'src/token.js': `const jwt = require('jsonwebtoken');\nconst config = require('config');\nexports.sign = (id) => jwt.sign({ id }, config.get('jwt.secret'));\n`,
    },
    'quiet: node-config with an override for production': {
      'package.json': '{"scripts":{"start":"node server.js"},"dependencies":{"config":"3.3.0","jsonwebtoken":"9.0.0"}}',
      'config/default.json': '{\n  "jwt": {\n    "secret": "dev-secret"\n  }\n}\n',
      'config/custom-environment-variables.json': '{ "jwt": { "secret": "JWT_SECRET" } }\n',
      'src/token.js': `const jwt = require('jsonwebtoken');\nconst config = require('config');\nexports.sign = (id) => jwt.sign({ id }, config.get('jwt.secret'));\n`,
    },
    'quiet: values that are filled in on the server': {
      'config.json': '{ "secret": "__JWT_SECRET__", "other": "#{JwtSecret}#", "third": "$JWT_SECRET", "fourth": "arn:aws:secretsmanager:eu-west-1:1:secret:jwt" }\n',
      'src/token.js': `const jwt = require('jsonwebtoken');\nconst config = require('../config.json');\nexports.a = (id) => jwt.sign({ id }, config.secret);\nexports.b = (id) => jwt.sign({ id }, config.other);\nexports.c = (id) => jwt.sign({ id }, config.third);\nexports.d = (id) => jwt.sign({ id }, config.fourth);\n`,
    },
    'env-var': { 'src/token.js': `const env = require('env-var');\nconst jwt = require('jsonwebtoken');\nconst secret = env.get('JWT_SECRET').default('supersecret').asString(); // BUG\nexports.sign = (id) => jwt.sign({ id }, secret);\n` },
    'nested destructuring of the config': {
      'src/config.js': `module.exports = {\n  port: 3000,\n  jwt: { secret: process.env.JWT_SECRET || 'shhhh', expiresIn: '7d' }, // BUG\n};\n`,
      'src/token.js': `const jwt = require('jsonwebtoken');\nconst { jwt: { secret, expiresIn } } = require('./config');\nexports.sign = (id) => jwt.sign({ id }, secret, { expiresIn });\n`,
    },
    'literal first, environment later': { 'src/token.js': `const jwt = require('jsonwebtoken');\nlet secret = 'supersecret'; // BUG\nif (process.env.JWT_SECRET) {\n  secret = process.env.JWT_SECRET;\n}\nexports.sign = (id) => jwt.sign({ id }, secret);\n` },
    'caller in a script does not hide the real one': {
      'scripts/a-token.js': `const { makeToken } = require('../src/token');\nconsole.log(makeToken({ id: 1 }, 'script-key'));\n`,
      'src/token.js': `const jwt = require('jsonwebtoken');\nfunction makeToken(user, key) {\n  return jwt.sign({ id: user.id }, key);\n}\nmodule.exports = { makeToken };\n`,
      'src/zlogin.js': `const { makeToken } = require('./token');\nexports.start = (user) => makeToken(user, 'supersecret'); // BUG\n`,
    },
    'signed cookies in hono': {
      'package.json': '{"dependencies":{"hono":"4.0.0"}}',
      'src/index.ts': `import { Hono } from 'hono';\nimport { setSignedCookie, getSignedCookie } from 'hono/cookie';\nconst app = new Hono();\nconst SECRET = 'my cookie secret'; // BUG\napp.post('/login', async (c) => {\n  const user = await check(await c.req.json());\n  await setSignedCookie(c, 'session', user.id, SECRET);\n  return c.json({ ok: true });\n});\napp.get('/me', async (c) => c.json({ id: await getSignedCookie(c, SECRET, 'session') }));\nexport default app;\n`,
    },
    'sealed session with a password': {
      'package.json': '{"dependencies":{"@tanstack/react-start":"1.0.0","react":"19.0.0"}}',
      'src/utils/session.ts': `import { useSession } from '@tanstack/react-start/server';\nexport function useAppSession() {\n  return useSession<{ userEmail: string }>({\n    password: 'ChangeThisBeforeShippingToProdOrYouWillBeFired', // BUG\n  });\n}\n`,
    },
    'quiet: default of a parameter that every call replaces': {
      'src/token.js': `const jwt = require('jsonwebtoken');\nfunction sign(user, secret = 'secret') {\n  return jwt.sign({ id: user.id }, secret);\n}\nmodule.exports = { sign };\n`,
      'src/login.js': `const { sign } = require('./token');\nexports.start = (user) => sign(user, process.env.JWT_SECRET);\n`,
    },
    'quiet: cloud variables of the development stage': {
      'wrangler.toml': `name = "api"\n[vars]\nLOG_LEVEL = "info"\n[env.dev.vars]\nJWT_SECRET = "dev-secret"\n`,
      'src/index.js': `import jwt from '@tsndr/cloudflare-worker-jwt';\nexport default { async fetch(req, env) { return Response.json(await jwt.sign({ id: 1 }, env.JWT_SECRET)); } };\n`,
    },
  });
  cases({ 'package.json': NEXT }, {
    'web crypto session': { 'lib/session.ts': `const SECRET = process.env.SESSION_SECRET || 'dev-session-secret'; // BUG\nasync function getKey() {\n  return crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);\n}\nexport async function signSession(id: string) {\n  const sig = await crypto.subtle.sign('HMAC', await getKey(), new TextEncoder().encode(id));\n  return id + '.' + Buffer.from(sig).toString('hex');\n}\n` },
    'quiet: web crypto key from the environment, and a cache key': {
      'lib/session.ts': `const enc = new TextEncoder();\nexport async function sessionKey() {\n  if (!process.env.SESSION_SECRET) throw new Error('SESSION_SECRET is missing');\n  return crypto.subtle.importKey('raw', enc.encode(process.env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);\n}\n`,
      'lib/etag.ts': `export async function etag(body: string) {\n  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('etag-v1'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);\n  return Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))).toString('hex');\n}\n`,
    },
  });
  cases({ 'requirements.txt': TOOLS }, {
    'except KeyError': { 'app/main.py': `import os\nimport jwt\ntry:\n    SECRET_KEY = os.environ["SECRET_KEY"]\nexcept KeyError:\n    SECRET_KEY = "dev-secret"  # BUG\n\ndef make(user):\n    return jwt.encode({"sub": user.id}, SECRET_KEY, algorithm="HS256")\n` },
    'default of a parameter': { 'app/token.py': `import jwt\n\ndef create_access_token(data: dict, secret: str = "supersecret"):  # BUG\n    return jwt.encode(data, secret, algorithm="HS256")\n` },
    'update with dict': { 'app.py': `from flask import Flask\napp = Flask(__name__)\napp.config.update(dict(SECRET_KEY="development key", DEBUG=False))  # BUG\n` },
  });
  cases({ 'package.json': PKG, 'requirements.txt': TOOLS }, {
    'fastapi-jwt-auth from the docs': { 'main.py': `from fastapi import FastAPI\nfrom fastapi_jwt_auth import AuthJWT\nfrom pydantic import BaseModel\napp = FastAPI()\n\nclass Settings(BaseModel):\n    authjwt_secret_key: str = "secret"  # BUG\n\n@AuthJWT.load_config\ndef get_config():\n    return Settings()\n` },
    'cloud variables': {
      'wrangler.toml': `name = "api"\nmain = "src/index.js"\n[vars]\nLOG_LEVEL = "info"\nJWT_SECRET = "supersecret" # BUG\n`,
      'src/index.js': `import jwt from '@tsndr/cloudflare-worker-jwt';\nexport default { async fetch(req, env) { return Response.json(await jwt.sign({ id: 1 }, env.JWT_SECRET)); } };\n`,
    },
    'quiet: cloudflare with a production section': {
      'wrangler.toml': `name = "api"\n[vars]\nJWT_SECRET = "localsecret"\n[env.production]\nname = "api-production"\n`,
      'src/index.js': `import jwt from '@tsndr/cloudflare-worker-jwt';\nexport default { async fetch(req, env) { return Response.json(await jwt.sign({ id: 1 }, env.JWT_SECRET)); } };\n`,
    },
    'quiet: wrangler with a value for local work and a build number': {
      'wrangler.toml': `name = "api"\n[vars]\nJWT_ISSUER = "https://acme.io"\nSESSION_SECRET_NAME = "session-key"\nJWT_ALGORITHM = "HS256"\nSESSION_COOKIE_NAME = "sid"\n`,
      'src/index.js': `export default { async fetch(req, env) { return Response.json([env.JWT_ISSUER, env.SESSION_SECRET_NAME, env.JWT_ALGORITHM, env.SESSION_COOKIE_NAME]); } };\n`,
    },
  });
});

describe('signing keys: defaults that never go live, and hashes that sign nobody in', () => {
  cases({ 'package.json': PKG }, {
    'quiet: helper that refuses its default in production': {
      'src/env.js': `const isProd = process.env.NODE_ENV === 'production';\nfunction env(name, devDefault) {\n  const value = process.env[name];\n  if (value) return value;\n  if (isProd) throw new Error(\`\${name} is required\`);\n  return devDefault;\n}\nmodule.exports = { jwtSecret: env('JWT_SECRET', 'dev-secret') };\n`,
      'src/token.js': `const jwt = require('jsonwebtoken');\nconst { jwtSecret } = require('./env');\nexports.sign = (user) => jwt.sign({ id: user.id }, jwtSecret);\n`,
    },
    'quiet: build phase placeholder': { 'src/auth.ts': `import jwt from 'jsonwebtoken';\nconst secret = process.env.NEXT_PHASE === 'phase-production-build' ? 'build-placeholder' : process.env.JWT_SECRET!;\nexport const sign = (id: string) => jwt.sign({ id }, secret);\n` },
    'quiet: default compared with itself by another name': {
      'src/config.js': `const defaults = { jwtSecret: 'dev-secret' };\nconst config = {\n  isProduction: process.env.NODE_ENV === 'production',\n  jwtSecret: process.env.JWT_SECRET || defaults.jwtSecret,\n};\nif (config.isProduction && config.jwtSecret === defaults.jwtSecret) {\n  throw new Error('JWT_SECRET must be set');\n}\nmodule.exports = config;\n`,
      'src/token.js': `const jwt = require('jsonwebtoken');\nconst config = require('./config');\nexports.sign = (id) => jwt.sign({ id }, config.jwtSecret);\n`,
    },
    'quiet: compose default that the app refuses for its length': {
      'docker-compose.yml': `services:\n  api:\n    image: ghcr.io/acme/api:latest\n    restart: always\n    environment:\n      JWT_SECRET: \${JWT_SECRET:-changeme}\n`,
      'src/env.ts': `import { z } from 'zod';\nexport const env = z.object({ JWT_SECRET: z.string().min(32) }).parse(process.env);\n`,
      'src/token.ts': `import jwt from 'jsonwebtoken';\nimport { env } from './env';\nexport const sign = (id: string) => jwt.sign({ id }, env.JWT_SECRET);\n`,
    },
    'quiet: token route for developers': { 'server.js': `const express = require('express');\nconst jwt = require('jsonwebtoken');\nconst app = express();\nif (process.env.NODE_ENV === 'development') {\n  app.get('/dev/token', (req, res) => {\n    res.json(jwt.sign({ id: 1 }, 'dev-only'));\n  });\n}\nif ('production' !== process.env.NODE_ENV) {\n  app.get('/whoami', (req, res) => res.json(jwt.verify(req.headers.token, 'dev-only')));\n}\napp.listen(3000);\n` },
    'quiet: session ids hashed for statistics': { 'src/analytics.js': `const { createHmac } = require('crypto');\nfunction anonymizeSession(sessionId) {\n  return createHmac('sha256', 'analytics-v1').update(sessionId).digest('hex').slice(0, 12);\n}\nmodule.exports = { anonymizeSession };\n` },
    'quiet: cookie value only used as cache key': { 'src/cache.js': `const crypto = require('crypto');\nconst cacheKeyForToken = (token) => crypto.createHmac('sha256', 'cache').update(token).digest('base64');\nmodule.exports = { cacheKeyForToken };\n` },
    'quiet: signed links and pictures': { 'src/links.js': `const crypto = require('crypto');\nconst DOWNLOAD_TOKEN_KEY = process.env.DOWNLOAD_TOKEN_KEY || 'downloads';\nexports.signDownload = (path) => crypto.createHmac('sha256', DOWNLOAD_TOKEN_KEY).update(path).digest('hex');\nexports.signImage = (path) => crypto.createHmac('sha256', 'imgproxy').update(path).digest('hex');\n` },
  });
  cases({ 'requirements.txt': TOOLS }, {
    'quiet: django refuses the default': { 'site/settings.py': `import os\nfrom django.core.exceptions import ImproperlyConfigured\nDEBUG = os.environ.get("DEBUG") == "1"\nSECRET_KEY = os.environ.get("DJANGO_SECRET_KEY", "django-insecure-dev")\nif not DEBUG and SECRET_KEY.startswith("django-insecure"):\n    raise ImproperlyConfigured("Set DJANGO_SECRET_KEY")\nINSTALLED_APPS = []\nROOT_URLCONF = "site.urls"\n` },
  });
});

describe('fixed passwords in lists, tables and small tools', () => {
  cases({ 'package.json': PKG }, {
    'fixed code in a list': { 'src/otp.js': `const express = require('express');\nconst router = express.Router();\nrouter.post('/verify-otp', async (req, res) => {\n  const { phone, otp } = req.body;\n  const record = await Otp.findOne({ phone });\n  if ([record.code, '123456'].includes(otp)) { // BUG\n    req.session.phone = phone;\n    return res.json({ ok: true });\n  }\n  res.status(401).end();\n});\nmodule.exports = router;\n` },
    'quiet: numbers that are no login codes': { 'src/login.js': `const express = require('express');\nconst router = express.Router();\nrouter.post('/login/wechat', async (req, res) => {\n  const { code } = req.body;\n  const reply = await fetch(process.env.WX + code).then((r) => r.json());\n  if (reply.code === 40029) return res.status(401).end();\n  if (reply.code === '0000') return res.json({ ok: true, token: reply.token });\n  res.status(500).end();\n});\nrouter.post('/phone/verify', (req, res) => {\n  const { countryCode, otp } = req.body;\n  if (countryCode === '0091') return res.json({ ok: true, region: 'IN' });\n  if (otp === '000000') return res.status(400).json({ error: 'Invalid code' });\n  res.status(400).end();\n});\nmodule.exports = router;\n` },
    'quiet: weak passwords refused': { 'src/signup.js': `const express = require('express');\nconst router = express.Router();\nconst COMMON = ['password', '123456', 'admin123'];\nrouter.post('/signup', async (req, res) => {\n  const { password } = req.body;\n  if (COMMON.includes(password)) return res.status(400).json({ error: 'Too common' });\n  if (['12345678', 'password1'].includes(password)) { res.status(422).json({ error: 'weak' }); return; }\n  if (password === 'password') { return res.status(400).json({ message: 'Choose another one' }); }\n  res.json({ ok: true });\n});\nmodule.exports = router;\n` },
    'quiet: refused passwords through variables': { 'src/signup.js': `const express = require('express');\nconst router = express.Router();\nconst COMMON = ['password', '123456'];\nconst isCommonPassword = (password) => COMMON.includes(password);\nfunction isBadPassword(password) {\n  return ['password1', 'qwerty123'].includes(password);\n}\nrouter.post('/signup', async (req, res) => {\n  const { password, otp } = req.body;\n  const invalid = password === 'password';\n  if (invalid || isCommonPassword(password)) return res.status(400).end();\n  const incorrect = ['000000', '123456'].includes(otp);\n  if (incorrect) return res.status(400).end();\n  req.session.ok = true;\n  res.end();\n});\nmodule.exports = router;\n` },
    'quiet: first password has to be changed': { 'src/login.js': `const express = require('express');\nconst bcrypt = require('bcrypt');\nconst router = express.Router();\nrouter.post('/login', async (req, res) => {\n  const { email, password } = req.body;\n  const user = await User.findOne({ email });\n  if (!user || !(await bcrypt.compare(password, user.hash))) return res.status(401).end();\n  if (password === 'changeme') {\n    req.session.mustChangePassword = true;\n  }\n  const isDefault = password === 'welcome1';\n  if (isDefault) {\n    req.session.mustChangePassword = true;\n    return res.redirect('/change-password');\n  }\n  req.session.userId = user.id;\n  res.end();\n});\nmodule.exports = router;\n` },
    'quiet: mock provider class': { 'src/sms/providers.js': `class TwilioOtpProvider {\n  generateOtp() { return String(require('crypto').randomInt(100000, 999999)); }\n}\nclass MockOtpProvider {\n  generateOtp() { return '123456'; }\n}\nmodule.exports = process.env.NODE_ENV === 'test' ? MockOtpProvider : TwilioOtpProvider;\n` },
    'table of users': { 'src/login.js': `const express = require('express');\nconst router = express.Router();\nconst USERS = {\n  admin: 'admin123', // BUG\n  editor: 'editor123',\n};\nrouter.post('/login', (req, res) => {\n  const { username, password } = req.body;\n  if (USERS[username] && USERS[username] === password) {\n    req.session.user = username;\n    return res.json({ ok: true });\n  }\n  res.status(401).end();\n});\nmodule.exports = router;\n` },
    'quiet: access key tables that are not admins, and hashes': { 'src/login.js': `const bcrypt = require('bcrypt');\nconst USERS = { admin: process.env.ADMIN_HASH };\nconst LABELS = { admin: 'Administrator', user: 'Member' };\nexports.login = async (req, res) => {\n  const { username, password } = req.body;\n  if (!USERS[username] || !(await bcrypt.compare(password, USERS[username]))) return res.status(401).end();\n  if (LABELS[username] === req.body.label) console.log('same');\n  req.session.user = username;\n  res.json({ ok: true });\n};\n` },
    'quiet: users of developers, only in development': { 'src/login.js': `const express = require('express');\nconst router = express.Router();\nconst DEV_USERS = { admin: 'admin' };\nrouter.post('/login', async (req, res) => {\n  const { username, password } = req.body;\n  if (process.env.NODE_ENV !== 'production') {\n    if (DEV_USERS[username] === password) {\n      req.session.user = username;\n      return res.end();\n    }\n  }\n  const user = await realLogin(username, password);\n  if (!user) return res.status(401).end();\n  req.session.user = user.id;\n  res.end();\n});\nmodule.exports = router;\n` },
    'basic-auth package': { 'server.js': `const http = require('http');\nconst auth = require('basic-auth');\nconst server = http.createServer((req, res) => {\n  const user = auth(req);\n  if (!user || user.name !== 'admin' || user.pass !== 'secret') { // BUG\n    res.statusCode = 401;\n    res.setHeader('WWW-Authenticate', 'Basic realm="admin"');\n    return res.end('Access denied');\n  }\n  res.end('Welcome');\n});\nserver.listen(3000);\n` },
    'key that opens admin routes': { 'src/admin.js': `const express = require('express');\nconst router = express.Router();\nrouter.get('/admin/export', async (req, res) => {\n  if (req.query.key !== 'letmein2024') return res.status(403).end(); // BUG\n  res.json(await User.find());\n});\nmodule.exports = router;\n` },
  });
  cases({ 'package.json': PKG, 'requirements.txt': TOOLS }, {
    'quiet: type and form checks': { 'src/login.js': `const express = require('express');\nconst bcrypt = require('bcrypt');\nconst router = express.Router();\nrouter.post('/login', async (req, res) => {\n  const { email, password, otp } = req.body;\n  if (typeof password !== 'string' || typeof req.body.email !== 'string') return res.status(400).end();\n  if (typeof otp !== 'undefined' && typeof otp !== 'string') return res.status(401).end();\n  const user = await User.findOne({ email });\n  if (!user || !(await bcrypt.compare(password, user.hash))) return res.status(401).end();\n  req.session.userId = user.id;\n  res.end();\n});\nmodule.exports = router;\n` },
    'quiet: development code inside a longer condition': { 'src/otp.js': `const express = require('express');\nconst router = express.Router();\nconst isDev = process.env.NODE_ENV !== 'production';\nrouter.post('/verify-otp', async (req, res) => {\n  const { phone, code } = req.body;\n  if ((isDev && code === '123456') || (await check(phone, code))) {\n    req.session.phone = phone;\n    return res.end();\n  }\n  res.status(401).end();\n});\nmodule.exports = router;\n` },
    'table of objects': { 'app.py': `from flask import Flask, request, session\napp = Flask(__name__)\nusers = {\n    "alice": {"password": "wonderland", "role": "user"},\n    "boss": {"password": "letmein", "role": "admin"},  # BUG\n}\n\n@app.route("/login", methods=["POST"])\ndef login():\n    user = users.get(request.form["username"])\n    if user and user["password"] == request.form["password"]:\n        session["user"] = request.form["username"]\n        return "ok"\n    return "no", 401\n` },
    'passport local with a fixed login': { 'src/passport.js': `const passport = require('passport');\nconst LocalStrategy = require('passport-local').Strategy;\npassport.use(new LocalStrategy((username, password, done) => {\n  if (username === 'admin' && password === 'admin') { // BUG\n    return done(null, { id: 1, username: 'admin', role: 'admin' });\n  }\n  return done(null, false);\n}));\n` },
    'graphql resolver with a fixed login': { 'src/resolvers.js': `const jwt = require('jsonwebtoken');\nmodule.exports = {\n  Mutation: {\n    login: async (_, { username, password }) => {\n      if (username === 'admin' && password === 'admin123') { // BUG\n        return { token: jwt.sign({ role: 'admin' }, process.env.JWT_SECRET) };\n      }\n      throw new Error('Wrong login');\n    },\n  },\n};\n` },
    'quiet: graphql login that compares': { 'src/resolvers.js': `const jwt = require('jsonwebtoken');\nconst bcrypt = require('bcrypt');\nmodule.exports = {\n  Mutation: {\n    login: async (_, { email, password }) => {\n      const user = await User.findOne({ email });\n      if (!user || !(await bcrypt.compare(password, user.hash))) throw new Error('Wrong login');\n      return { token: jwt.sign({ id: user.id }, process.env.JWT_SECRET) };\n    },\n    resetPassword: async (_, { token, password }) => {\n      if (password === 'password') throw new Error('Choose another password');\n      return accounts.reset(token, password);\n    },\n  },\n};\n` },
    'quiet: shared password in front of the staging site': { 'server.js': `const express = require('express');\nconst basicAuth = require('express-basic-auth');\nconst app = express();\nif (process.env.STAGING === 'true') {\n  app.use(basicAuth({ users: { team: 'letmein' }, challenge: true }));\n}\napp.listen(3000);\n` },
  });
  cases({ 'requirements.txt': TOOLS }, {
    'table of users': { 'app.py': `from flask import Flask, request, session\napp = Flask(__name__)\nUSERS = {"admin": "admin123", "bob": "hunter2"}  # BUG\n\n@app.route("/login", methods=["POST"])\ndef login():\n    username = request.form["username"]\n    password = request.form["password"]\n    if username in USERS and USERS[username] == password:\n        session["user"] = username\n        return "ok"\n    return "no", 401\n` },
    'flask-httpauth': { 'app.py': `from flask import Flask\nfrom flask_httpauth import HTTPBasicAuth\nfrom werkzeug.security import generate_password_hash, check_password_hash\napp = Flask(__name__)\nauth = HTTPBasicAuth()\nusers = {\n    "admin": generate_password_hash("secret"),  # BUG\n}\n\n@auth.verify_password\ndef verify_password(username, password):\n    if username in users and check_password_hash(users.get(username), password):\n        return username\n` },
    'quiet: flask with a hash in the table': { 'app.py': `import os\nfrom flask import Flask, request, session\nfrom werkzeug.security import check_password_hash\napp = Flask(__name__)\nUSERS = {"admin": os.environ["ADMIN_HASH"], "reader": {"password": os.environ["READER"]}}\n\n@app.route("/login", methods=["POST"])\ndef login():\n    stored = USERS.get(request.form["username"])\n    if not stored or not check_password_hash(stored, request.form["password"]):\n        return "no", 401\n    session["user"] = request.form["username"]\n    return "ok"\n` },
    'streamlit': { 'app.py': `import streamlit as st\npassword = st.text_input("Admin password", type="password")\nif password == "admin123":  # BUG\n    st.session_state["authenticated"] = True\nelse:\n    st.stop()\n` },
    'quiet: streamlit with secrets': { 'app.py': `import streamlit as st\npassword = st.text_input("Password", type="password")\nif password == st.secrets["password"]:\n    st.session_state["ok"] = True\nif password == "":\n    st.stop()\n` },
    'quiet: streamlit asks for a word and an api key': { 'app.py': `import streamlit as st\nconfirm = st.text_input("Type DELETE to confirm")\nif confirm == "DELETE":\n    wipe()\napi_key = st.text_input("OpenAI key", type="password")\nif not api_key:\n    st.stop()\nif api_key == "sk-...":\n    st.error("Use your own key")\n` },
    'gradio': { 'app.py': `import gradio as gr\ndemo = gr.Interface(fn=run, inputs="text", outputs="text")\ndemo.launch(auth=("admin", "pass1234"), server_name="0.0.0.0")  # BUG\n` },
    'quiet: gradio with the environment': { 'app.py': `import os\nimport gradio as gr\ndemo = gr.Interface(fn=run, inputs="text", outputs="text")\ndemo.launch(auth=(os.environ["GRADIO_USER"], os.environ["GRADIO_PASSWORD"]))\n` },
    'quiet: public demo in gradio': { 'app.py': `import gradio as gr\ndemo = gr.Blocks()\ndemo.launch(auth=("demo", "demo"))\n` },
    'fastapi basic from the docs': { 'main.py': `import secrets\nfrom fastapi import Depends, FastAPI, HTTPException\nfrom fastapi.security import HTTPBasic, HTTPBasicCredentials\napp = FastAPI()\nsecurity = HTTPBasic()\n\ndef admin(credentials: HTTPBasicCredentials = Depends(security)):\n    ok_user = secrets.compare_digest(credentials.username.encode("utf8"), b"stanleyjobson")\n    ok_password = secrets.compare_digest(credentials.password.encode("utf8"), b"swordfish")  # BUG\n    if not (ok_user and ok_password):\n        raise HTTPException(status_code=401)\n    return credentials.username\n` },
  });
});

describe('admin accounts made in other places', () => {
  cases({ 'package.json': PKG }, {
    'admin when the database opens': { 'server.js': `const express = require('express');\nconst mongoose = require('mongoose');\nconst User = require('./user');\nconst app = express();\nconst createAdmin = async () => {\n  if (await User.countDocuments()) return;\n  await new User({ username: 'admin', password: 'admin123', role: 'admin' }).save(); // BUG\n};\nmongoose.connection.once('open', createAdmin);\napp.listen(3000);\n` },
    'quiet: admin made only outside production, guard at the call': {
      'src/seed-admin.js': `const User = require('./user');\nconst bcrypt = require('bcrypt');\nasync function createDefaultAdmin() {\n  if (await User.findOne({ role: 'admin' })) return;\n  await User.create({ email: 'admin@example.com', role: 'admin', password: await bcrypt.hash('admin123', 10) });\n}\nmodule.exports = { createDefaultAdmin };\n`,
      'server.js': `const express = require('express');\nconst { createDefaultAdmin } = require('./src/seed-admin');\nconst app = express();\napp.listen(3000, async () => {\n  if (process.env.NODE_ENV !== 'production') {\n    await createDefaultAdmin();\n  }\n});\n`,
    },
    'quiet: admin made behind a switch at the call': {
      'src/setup.js': `const User = require('./user');\nasync function createDefaultAdmin() {\n  await User.create({ email: 'admin@example.com', role: 'admin', password: 'admin123' });\n}\nmodule.exports = { createDefaultAdmin };\n`,
      'server.js': `const express = require('express');\nconst { createDefaultAdmin } = require('./src/setup');\nconst app = express();\nif (process.env.SEED_DEMO_DATA === 'true') createDefaultAdmin();\napp.listen(3000);\n`,
    },
    'schema file that the server runs': {
      'server.js': `const express = require('express');\nconst fs = require('fs');\nconst db = require('better-sqlite3')('app.db');\ndb.exec(fs.readFileSync(__dirname + '/schema.sql', 'utf8'));\nexpress().listen(3000);\n`,
      'schema.sql': `CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT, password TEXT, role TEXT);\nINSERT OR IGNORE INTO users (id, username, password, role) VALUES (1, 'admin', 'admin123', 'admin'); -- BUG\n`,
    },
    'quiet: locked system account in a migration': {
      'migrations/001_users.sql': `CREATE TABLE users (id serial primary key, username text, password_hash text, role text);\nINSERT INTO users (username, password_hash, role) VALUES ('system', '!', 'admin');\n`,
      'db/migrations/002.js': `exports.up = async (knex) => {\n  await knex('users').insert({ username: 'admin', password_hash: 'locked', role: 'admin' });\n};\n`,
    },
  });
  cases({ 'requirements.txt': TOOLS }, {
    'superuser in the entrypoint': {
      'entrypoint.sh': `#!/bin/sh\npython manage.py migrate\necho "from django.contrib.auth.models import User; User.objects.create_superuser('admin', 'admin@example.com', 'admin')" | python manage.py shell # BUG\nexec gunicorn site.wsgi\n`,
      'site/settings.py': 'import os\nSECRET_KEY = os.environ["SECRET_KEY"]\nINSTALLED_APPS = []\n',
    },
    'superuser by variable': {
      'Dockerfile': `FROM python:3.12\nCOPY . .\nCMD python manage.py migrate && DJANGO_SUPERUSER_PASSWORD=admin123 python manage.py createsuperuser --noinput --username admin ; gunicorn site.wsgi # BUG\n`,
      'site/settings.py': 'import os\nSECRET_KEY = os.environ["SECRET_KEY"]\nINSTALLED_APPS = []\n',
    },
    'quiet: superuser with a variable in the entrypoint': {
      'entrypoint.sh': `#!/bin/sh\npython manage.py migrate\nDJANGO_SUPERUSER_PASSWORD="$ADMIN_PASSWORD" python manage.py createsuperuser --noinput --username admin --email admin@example.com || true\nexec gunicorn site.wsgi\n`,
      'site/settings.py': 'import os\nSECRET_KEY = os.environ["SECRET_KEY"]\nINSTALLED_APPS = []\n',
    },
    'quiet: help text in the entrypoint, and a switch': { 'entrypoint.sh': `#!/bin/sh\necho "Run DJANGO_SUPERUSER_PASSWORD=yourpassword manage.py createsuperuser to make an admin"\nif [ "$CREATE_DEMO_ADMIN" = "1" ]; then\n  DJANGO_SUPERUSER_PASSWORD=admin python manage.py createsuperuser --noinput\nfi\nexec gunicorn site.wsgi\n` },
  });
});

describe('a password check that decides nothing', () => {
  cases({ 'package.json': PKG }, {
    'compare without await': { 'src/login.js': `const express = require('express');\nconst bcrypt = require('bcrypt');\nconst router = express.Router();\nrouter.post('/login', async (req, res) => {\n  const { email, password } = req.body;\n  const user = await User.findOne({ email });\n  const match = bcrypt.compare(password, user.hash); // BUG\n  if (!match) return res.status(401).end();\n  req.session.userId = user.id;\n  res.json({ ok: true });\n});\nrouter.post('/admin/login', async (req, res) => {\n  const user = await User.findOne({ email: req.body.email });\n  if (!bcrypt.compare(req.body.password, user.hash)) { // BUG\n    return res.status(401).end();\n  }\n  req.session.userId = user.id;\n  res.json({ ok: true });\n});\nmodule.exports = router;\n` },
    'quiet: awaited, returned and callback compares': { 'src/users.js': `const bcrypt = require('bcrypt');\nconst same = (password, hash) => bcrypt.compare(password, hash);\nasync function login(email, password) {\n  const user = await User.findOne({ email });\n  const ok = await same(password, user.hash);\n  if (!ok) return null;\n  return user;\n}\nfunction loginOld(email, password, cb) {\n  User.findOne({ email }, (err, user) => {\n    bcrypt.compare(password, user.hash, (err, ok) => {\n      if (!ok) return cb(null, false);\n      cb(null, user);\n    });\n  });\n}\nfunction loginThen(email, password) {\n  return User.findOne({ email }).then((user) => bcrypt.compare(password, user.hash).then((ok) => (ok ? user : null)));\n}\nasync function both(password, user) {\n  const [ok, fresh] = await Promise.all([bcrypt.compare(password, user.hash), load(user.id)]);\n  const pending = bcrypt.compare(password, user.hash);\n  const late = await pending;\n  return ok && late && fresh;\n}\nmodule.exports = { login, loginOld, loginThen, both };\n` },
    'quiet: promise awaited later, and property results': { 'src/login.js': `const bcrypt = require('bcrypt');\nasync function login(email, password) {\n  const user = await User.findOne({ email });\n  const pending = bcrypt.compare(password, user.hash);\n  await audit(email);\n  if (!(await pending)) return null;\n  const result = {};\n  result.valid = await bcrypt.compare(password, user.hash);\n  const valid = await bcrypt.compare(password, user.hash);\n  createSession(user.id);\n  return { valid, result };\n}\nmodule.exports = { login };\n` },
    'answer of the compare thrown away': { 'src/login.js': `const express = require('express');\nconst bcrypt = require('bcrypt');\nconst router = express.Router();\nrouter.post('/login', async (req, res) => {\n  const { email, password } = req.body;\n  const user = await User.findOne({ email });\n  if (!user) return res.status(401).end();\n  await bcrypt.compare(password, user.hash); // BUG\n  req.session.userId = user.id;\n  res.json({ ok: true });\n});\nmodule.exports = router;\n` },
    'quiet: dummy compare against timing attacks': { 'src/login.js': `const express = require('express');\nconst bcrypt = require('bcrypt');\nconst router = express.Router();\nconst DUMMY = '$2b$10$abcdefghijklmnopqrstuv';\nrouter.post('/login', async (req, res) => {\n  const { email, password } = req.body;\n  const user = await User.findOne({ email });\n  if (!user) {\n    await bcrypt.compare(password, DUMMY);\n    return res.status(401).end();\n  }\n  if (!(await bcrypt.compare(password, user.hash))) return res.status(401).end();\n  req.session.userId = user.id;\n  res.json({ ok: true });\n});\nmodule.exports = router;\n` },
    'quiet: strength check that is async and not awaited': {
      'src/rules.js': `async function validatePassword(password) {\n  return password.length > 11;\n}\nmodule.exports = { validatePassword };\n`,
      'src/signup.js': `const express = require('express');\nconst { validatePassword } = require('./rules');\nconst router = express.Router();\nrouter.post('/signup', async (req, res) => {\n  if (!validatePassword(req.body.password)) return res.status(400).end();\n  await User.create(req.body.email, req.body.password);\n  req.session.ok = true;\n  res.end();\n});\nmodule.exports = router;\n`,
    },
    'quiet: helper that answers the request itself': {
      'src/check.js': `const bcrypt = require('bcrypt');\nfunction checkPassword(password, hash, res) {\n  if (!bcrypt.compareSync(password, hash)) {\n    res.status(401).end();\n    return false;\n  }\n  return true;\n}\nmodule.exports = { checkPassword };\n`,
      'src/login.js': `const express = require('express');\nconst { checkPassword } = require('./check');\nconst router = express.Router();\nrouter.post('/login', async (req, res) => {\n  const user = await User.findOne({ email: req.body.email });\n  checkPassword(req.body.password, user.hash, res);\n  if (res.headersSent) return;\n  req.session.userId = user.id;\n  res.end();\n});\nmodule.exports = router;\n`,
    },
  });
  cases({ 'package.json': PKG, 'requirements.txt': TOOLS }, {
    'project helper without await': {
      'src/hash.js': `const bcrypt = require('bcrypt');\nasync function verifyPassword(password, hash) {\n  return bcrypt.compare(password, hash);\n}\nmodule.exports = { verifyPassword };\n`,
      'src/login.js': `const express = require('express');\nconst { verifyPassword } = require('./hash');\nconst router = express.Router();\nrouter.post('/login', async (req, res) => {\n  const user = await User.findOne({ email: req.body.email });\n  if (!user || !verifyPassword(req.body.password, user.hash)) { // BUG\n    return res.status(401).end();\n  }\n  req.session.userId = user.id;\n  res.end();\n});\nmodule.exports = router;\n`,
    },
    'python coroutine': { 'app/login.py': `import bcrypt\nfrom fastapi import APIRouter, HTTPException\nrouter = APIRouter()\n\nasync def verify_password(password, hashed):\n    return bcrypt.checkpw(password.encode(), hashed)\n\n@router.post("/login")\nasync def login(data: dict):\n    user = await find(data["email"])\n    if not verify_password(data["password"], user.hash):  # BUG\n        raise HTTPException(401)\n    return {"access_token": create_access_token(user.id)}\n` },
    'the answer of the compare is never read': { 'src/login.js': `const express = require('express');\nconst bcrypt = require('bcryptjs');\nconst jwt = require('jsonwebtoken');\nconst router = express.Router();\nrouter.post('/login', async (req, res) => {\n  const { email, password } = req.body;\n  const user = await User.findOne({ email });\n  const isMatch = await bcrypt.compare(password, user.password); // BUG\n  const token = jwt.sign({ id: user.id }, process.env.JWT_SECRET);\n  res.json({ token });\n});\nmodule.exports = router;\n` },
    'quiet: change of password asks for the old one': { 'src/account.js': `const express = require('express');\nconst bcrypt = require('bcrypt');\nconst router = express.Router();\nrouter.post('/password', requireUser, async (req, res) => {\n  const { currentPassword, newPassword } = req.body;\n  if (newPassword === currentPassword) return res.status(400).end();\n  const same = await bcrypt.compare(currentPassword, req.user.hash);\n  if (!same) return res.status(401).end();\n  await req.user.update({ hash: await bcrypt.hash(newPassword, 12) });\n  req.session.regenerate(() => res.end());\n});\nmodule.exports = router;\n` },
  });
  cases({ 'requirements.txt': TOOLS }, {
    'answer of the check thrown away': { 'app.py': `from flask import Flask, request, session\nfrom werkzeug.security import check_password_hash\napp = Flask(__name__)\n\n@app.route("/login", methods=["POST"])\ndef login():\n    user = find(request.form["email"])\n    check_password_hash(user.password, request.form["password"])  # BUG\n    session["user_id"] = user.id\n    return "ok"\n` },
    'quiet: argon2 raises by itself': { 'app/login.py': `from argon2 import PasswordHasher\nfrom flask import Flask, request, session\napp = Flask(__name__)\nph = PasswordHasher()\n\n@app.route("/login", methods=["POST"])\ndef login():\n    user = find(request.form["email"])\n    ph.verify(user.password_hash, request.form["password"])\n    session["user_id"] = user.id\n    return "ok"\n` },
    'quiet: check raises by itself through a helper': {
      'app/auth.py': `import bcrypt\nfrom fastapi import HTTPException\n\ndef verify_password(password, hashed):\n    if not bcrypt.checkpw(password.encode(), hashed):\n        raise HTTPException(401)\n    return True\n`,
      'app/login.py': `from fastapi import APIRouter\nfrom app.auth import verify_password\nrouter = APIRouter()\n\n@router.post("/login")\ndef login(data: dict):\n    user = find(data["email"])\n    verify_password(data["password"], user.hash)\n    return {"access_token": create_access_token(user.id)}\n`,
    },
  });
});

describe('a login that never looks at the password, in other styles', () => {
  cases({ 'package.json': PKG }, {
    'check function that never looks at the password': {
      'src/users.js': `async function validateUser(email, password) {\n  const user = await db.user.findUnique({ where: { email } });\n  if (!user) return null;\n  return user; // BUG\n}\nmodule.exports = { validateUser };\n`,
      'src/login.js': `const express = require('express');\nconst { validateUser } = require('./users');\nconst router = express.Router();\nrouter.post('/login', async (req, res) => {\n  const user = await validateUser(req.body.email, req.body.password);\n  if (!user) return res.status(401).end();\n  req.session.userId = user.id;\n  res.json({ ok: true });\n});\nmodule.exports = router;\n`,
    },
    'quiet: sign-up asks whether the account exists': {
      'src/users.js': `async function checkUser(email, password) {\n  const existing = await User.findOne({ email });\n  return existing;\n}\nmodule.exports = { checkUser };\n`,
      'src/signup.js': `const express = require('express');\nconst { checkUser } = require('./users');\nconst router = express.Router();\nrouter.post('/signup', async (req, res) => {\n  const { email, password } = req.body;\n  if (await checkUser(email, password)) return res.status(409).end();\n  const user = await User.create({ email, password });\n  req.session.userId = user.id;\n  res.json({ ok: true });\n});\nmodule.exports = router;\n`,
    },
    'quiet: proxied login with a check that the fields are there': { 'src/login.js': `const express = require('express');\nconst axios = require('axios');\nconst router = express.Router();\nrouter.post('/login', async (req, res) => {\n  const body = req.body;\n  if (!body.email || !body.password) return res.status(400).json({ error: 'Missing' });\n  const { data } = await axios({ method: 'post', url: process.env.AUTH_URL, data: body });\n  res.cookie('token', data.token, { httpOnly: true });\n  res.json({ ok: true });\n});\nmodule.exports = router;\n` },
    'quiet: login by link, looks whether the account has a password': { 'src/login.js': `const express = require('express');\nconst router = express.Router();\nrouter.post('/login', async (req, res) => {\n  const user = await User.findOne({ email: req.body.email });\n  if (!user.password) {\n    await sendLink(user.email);\n  }\n  res.cookie('login_email', req.body.email);\n  res.json({ next: 'mail' });\n});\nmodule.exports = router;\n` },
  });
  cases({ 'package.json': NEXT }, {
    'server action, two steps away': {
      'lib/auth.ts': `import { users } from './users';\nexport async function verifyCredentials(email: string, password: string) {\n  const user = await users.byEmail(email);\n  return user ? { id: user.id, role: user.role } : null; // BUG\n}\n`,
      'app/login/actions.ts': `'use server';\nimport { verifyCredentials } from '@/lib/auth';\nimport { createSession } from '@/lib/session';\nexport async function loginAction(formData: FormData) {\n  const user = await verifyCredentials(String(formData.get('email')), String(formData.get('password')));\n  if (!user) return { error: 'Wrong' };\n  await createSession(user.id);\n}\n`,
    },
    'authorize with names taken out': { 'auth.ts': `import NextAuth from 'next-auth';\nimport Credentials from 'next-auth/providers/credentials';\nexport const { handlers, auth } = NextAuth({\n  providers: [Credentials({\n    credentials: { email: {}, password: {} },\n    async authorize(credentials) {\n      const { email, password } = credentials as { email: string; password: string };\n      const user = await db.user.findUnique({ where: { email } });\n      if (!user) return null;\n      return user; // BUG\n    },\n  })],\n});\n` },
    'authorize with names in the parameters': { 'auth.ts': `import NextAuth from 'next-auth';\nimport Credentials from 'next-auth/providers/credentials';\nexport const { handlers, auth } = NextAuth({\n  providers: [Credentials({\n    credentials: { email: {}, password: {} },\n    authorize: async ({ email, password }) => {\n      const user = await db.user.findUnique({ where: { email } });\n      return user; // BUG\n    },\n  })],\n});\n` },
    'quiet: authorize that asks a helper': {
      'auth.ts': `import NextAuth from 'next-auth';\nimport Credentials from 'next-auth/providers/credentials';\nimport { checkLogin } from './lib/users';\nexport const { handlers, auth } = NextAuth({\n  secret: process.env.AUTH_SECRET,\n  providers: [Credentials({\n    credentials: { email: {}, password: {} },\n    authorize: async ({ email, password }) => {\n      const user = await checkLogin(email as string, password as string);\n      return user ?? null;\n    },\n  })],\n});\n`,
      'lib/users.ts': `import { compare } from 'bcryptjs';\nexport async function checkLogin(email: string, password: string) {\n  const user = await db.user.findUnique({ where: { email } });\n  return user && (await compare(password, user.hash)) ? user : null;\n}\n`,
    },
    'quiet: authorize with zod and a token': { 'auth.ts': `import NextAuth from 'next-auth';\nimport Credentials from 'next-auth/providers/credentials';\nexport default NextAuth({\n  providers: [Credentials({\n    credentials: { email: { type: 'email' }, password: { type: 'password' } },\n    async authorize(credentials) {\n      const parsed = schema.safeParse(credentials);\n      if (!parsed.success) return null;\n      const user = await getUser(parsed.data.email);\n      if (!user) return null;\n      const match = await verify(user.hash, parsed.data.password);\n      return match ? user : null;\n    },\n  })],\n});\n` },
    'quiet: login route that passes the raw body on': { 'app/api/login/route.ts': `import { cookies } from 'next/headers';\nimport { NextResponse } from 'next/server';\nexport async function POST(request: Request) {\n  const body = await request.text();\n  const { email, password } = JSON.parse(body);\n  if (!email || !password) return NextResponse.json({ error: 'Missing' }, { status: 400 });\n  const upstream = await fetch(\`\${process.env.API_URL}/login\`, { method: 'POST', body });\n  if (!upstream.ok) return NextResponse.json({ error: 'No' }, { status: 401 });\n  const { token } = await upstream.json();\n  (await cookies()).set('session', token, { httpOnly: true });\n  return NextResponse.json({ ok: true });\n}\n` },
  });
  cases({ 'requirements.txt': TOOLS }, {
    'check that returns the user': {
      'app/auth.py': `def authenticate_user(db, username: str, password: str):\n    user = db.query(User).filter(User.username == username).first()\n    if not user:\n        return False\n    return user  # BUG\n`,
      'app/login.py': `from fastapi import APIRouter, Depends, HTTPException\nfrom app.auth import authenticate_user\nrouter = APIRouter()\n\n@router.post("/token")\ndef token(form=Depends(), db=Depends(get_db)):\n    user = authenticate_user(db, form.username, form.password)\n    if not user:\n        raise HTTPException(401)\n    return {"access_token": create_access_token(user.id)}\n`,
    },
  });
  cases({ 'package.json': PKG, 'requirements.txt': TOOLS }, {
    'quiet: form check named like a login check': { 'src/login.js': `const express = require('express');\nconst auth = require('./auth-service');\nconst router = express.Router();\nfunction validateLogin(email, password) {\n  const errors = {};\n  if (!/@/.test(email)) errors.email = 'Not an email address';\n  return errors;\n}\nrouter.post('/login', async (req, res) => {\n  const { email, password } = req.body;\n  if (Object.keys(validateLogin(email, password)).length) return res.status(400).end();\n  const user = await auth.find(email, password);\n  if (!user) return res.status(401).end();\n  req.session.userId = user.id;\n  res.end();\n});\nmodule.exports = router;\n` },
    'django backend': { 'accounts/backends.py': `from django.contrib.auth.backends import ModelBackend\nfrom django.contrib.auth import get_user_model\n\nclass EmailBackend(ModelBackend):\n    def authenticate(self, request, username=None, password=None, **kwargs):\n        User = get_user_model()\n        user = User.objects.filter(email=username).first()\n        if user is None:\n            return None\n        return user  # BUG\n` },
    'quiet: django backend that checks': { 'accounts/backends.py': `from django.contrib.auth.backends import BaseBackend, ModelBackend\nfrom django.contrib.auth import get_user_model\n\nclass EmailBackend(ModelBackend):\n    def authenticate(self, request, username=None, password=None, **kwargs):\n        user = get_user_model().objects.filter(email=username).first()\n        if user and user.check_password(password) and self.user_can_authenticate(user):\n            return user\n        return None\n\nclass HeaderBackend(BaseBackend):\n    def authenticate(self, request, token=None):\n        return tokens.owner(token)\n\nclass LinkBackend(ModelBackend):\n    def authenticate(self, request, **credentials):\n        return super().authenticate(request, **credentials)\n` },
    'admin panel from the docs': { 'admin.py': `from sqladmin.authentication import AuthenticationBackend\nfrom starlette.requests import Request\n\nclass AdminAuth(AuthenticationBackend):\n    async def login(self, request: Request) -> bool:\n        form = await request.form()\n        username, password = form["username"], form["password"]\n        request.session.update({"token": "..."})  # BUG\n        return True\n` },
    'everything that was filled in is accepted': { 'src/login.js': `const express = require('express');\nconst jwt = require('jsonwebtoken');\nconst router = express.Router();\nrouter.post('/login', (req, res) => {\n  const { email, password } = req.body;\n  if (email && password) {\n    const token = jwt.sign({ email }, process.env.JWT_SECRET); // BUG\n    return res.json({ token });\n  }\n  res.status(400).end();\n});\nmodule.exports = router;\n` },
    'everything that was filled in is accepted, in Python': { 'main.py': `from fastapi import FastAPI, HTTPException\nfrom pydantic import BaseModel\napp = FastAPI()\n\nclass Login(BaseModel):\n    username: str\n    password: str\n\n@app.post("/login")\ndef login(data: Login):\n    if data.username and data.password:\n        return {"access_token": create_access_token(data.username)}  # BUG\n    raise HTTPException(400)\n` },
    'everything that was filled in is accepted, in NextAuth': { 'auth.ts': `import NextAuth from 'next-auth';\nimport Credentials from 'next-auth/providers/credentials';\nexport const { handlers, auth } = NextAuth({\n  providers: [Credentials({\n    credentials: { email: {}, password: {} },\n    async authorize(credentials) {\n      if (credentials?.email && credentials?.password) {\n        return { id: '1', email: credentials.email as string }; // BUG\n      }\n      return null;\n    },\n  })],\n});\n` },
    'quiet: next-auth asks another server': { 'auth.ts': `import NextAuth from 'next-auth';\nimport Credentials from 'next-auth/providers/credentials';\nexport const { handlers, auth } = NextAuth({\n  providers: [Credentials({\n    credentials: { email: {}, password: {} },\n    async authorize(credentials) {\n      if (credentials?.email && credentials?.password) {\n        const res = await fetch(process.env.API_URL + '/login', { method: 'POST', body: JSON.stringify(credentials) });\n        if (!res.ok) return null;\n        return await res.json();\n      }\n      return null;\n    },\n  })],\n});\n` },
    'quiet: python login hands the whole form on': { 'main.py': `from fastapi import FastAPI, HTTPException\nfrom pydantic import BaseModel\napp = FastAPI()\n\nclass Login(BaseModel):\n    username: str\n    password: str\n\n@app.post("/login")\ndef login(data: Login):\n    if data.username and data.password:\n        user = accounts.sign_in(data)\n        if user:\n            return {"access_token": create_access_token(user.id)}\n    raise HTTPException(400)\n` },
    'quiet: login in two steps, the first one only looks who it is': { 'src/login.js': `const express = require('express');\nconst router = express.Router();\nrouter.post('/login', async (req, res) => {\n  const { email, password } = req.body;\n  if (email && password) {\n    const user = await accounts.signIn(email, password);\n    if (!user) return res.status(401).end();\n    req.session.userId = user.id;\n    return res.end();\n  }\n  if (email && !password) return res.json({ next: 'password' });\n  res.status(400).end();\n});\nmodule.exports = router;\n` },
    'quiet: sign-up with both fields filled in': { 'src/signup.js': `const express = require('express');\nconst bcrypt = require('bcrypt');\nconst router = express.Router();\nrouter.post('/register', async (req, res) => {\n  const { email, password } = req.body;\n  if (email && password) {\n    const user = await User.create({ email, hash: await bcrypt.hash(password, 12) });\n    req.session.userId = user.id;\n    return res.status(201).end();\n  }\n  res.status(400).end();\n});\nmodule.exports = router;\n` },
    'passport local': { 'src/passport.js': `const passport = require('passport');\nconst LocalStrategy = require('passport-local').Strategy;\npassport.use(new LocalStrategy(async (username, password, done) => {\n  const user = await User.findOne({ username });\n  if (!user) return done(null, false);\n  return done(null, user); // BUG\n}));\n` },
    'quiet: passport with a check elsewhere': { 'src/passport.js': `const passport = require('passport');\nconst LocalStrategy = require('passport-local').Strategy;\npassport.use(new LocalStrategy(User.authenticate()));\npassport.use('two', new LocalStrategy({ usernameField: 'email' }, verifyUser));\npassport.use('three', new LocalStrategy((username, password, done) => {\n  User.findOne({ username }, (err, user) => {\n    if (err) return done(err);\n    if (!user || !user.validPassword(password)) return done(null, false);\n    return done(null, user);\n  });\n}));\n` },
    'quiet: login form in the browser': { 'src/LoginForm.jsx': `import { useState } from 'react';\nexport function LoginForm({ onLogin }) {\n  const [email, setEmail] = useState('');\n  const [password, setPassword] = useState('');\n  async function handleLogin(e) {\n    e.preventDefault();\n    if (email && password) {\n      const { token } = await api.login({ email, password });\n      localStorage.setItem('token', token);\n      onLogin();\n    }\n  }\n  return <form onSubmit={handleLogin}><input value={email} onChange={(e) => setEmail(e.target.value)} /></form>;\n}\n` },
  });
});

describe('what a finding says', () => {
  it('never shows the value, and explains itself without jargon', async () => {
    const all = await scan({
      'package.json': PKG,
      'auth.js': `const SECRET = process.env.JWT_SECRET || 'supersecretkey';\n${SIGN}`,
      'server.js': `const ADMIN = process.env.ADMIN_PASSWORD || 'hunter2hunter';\nconst app = require('express')();\napp.post('/admin/login', (req, res) => {\n  if (req.body.password === ADMIN) return res.json({ token: createSession('admin') });\n  res.status(401).end();\n});\napp.listen(3000);\n`,
    });
    expect(all.map((f) => [f.file, f.severity])).toEqual([['auth.js', 'critical'], ['server.js', 'high']]);
    for (const f of all) {
      expect(`${f.message} ${f.fix}`).not.toMatch(/supersecretkey|hunter2|[!\u2014](?!process|user|\()/);
      expect(f.message.split(/[.](?:\s|$)/).filter(Boolean).length).toBeLessThanOrEqual(3);
    }
    expect(all[0]!.message).toContain('JWT_SECRET');
  });

  it('says what is wrong with a check that decides nothing, and where a live value belongs', async () => {
    const route = (check: string) => `const bcrypt = require('bcrypt');\nconst app = require('express')();\napp.post('/login', async (req, res) => {\n  const user = await User.findOne({ email: req.body.email });\n  ${check}\n  req.session.userId = user.id;\n  res.end();\n});\napp.listen(3000);\n`;
    const all = await scan({
      'package.json': PKG,
      'a.js': route('if (!bcrypt.compare(req.body.password, user.hash)) return res.status(401).end();'),
      'b.js': route('await bcrypt.compare(req.body.password, user.hash);'),
      'wrangler.toml': '[vars]\nJWT_SECRET = "supersecret"\n',
      'worker.js': `import jwt from '@tsndr/cloudflare-worker-jwt';\nexport default { async fetch(req, env) { return Response.json(await jwt.sign({ id: 1 }, env.JWT_SECRET)); } };\n`,
    });
    const said = Object.fromEntries(all.map((f) => [`${f.file}:${f.line}`, f]));
    expect(Object.keys(said).sort()).toEqual(['a.js:5', 'b.js:5', 'wrangler.toml:2']);
    expect(said['a.js:5']!.message).toContain('every password is accepted');
    expect(said['b.js:5']!.message).toContain('nothing looks at the answer');
    expect(said['wrangler.toml:2']!.fix).toContain('wrangler secret put JWT_SECRET');
    for (const f of all) {
      expect(f.severity).toBe('critical');
      expect(`${f.message} ${f.fix}`).not.toMatch(/supersecret|[!\u2014](?!user|\()/);
    }
  });

  it('leaves a line to hardcoded-secret when that rule reports it', async () => {
    const key = ['q7Xv2', 'Lk9Rt', '4Wz8', 'Bn3Mc'].join('');
    const files = { 'package.json': PKG, 'auth.js': `const SECRET = process.env.JWT_SECRET || '${key}';\n${SIGN}` };
    const graph = await graphOf(files);
    const ctx = { graph, setting: {}, online: false };
    expect(placesOf(await hardcodedSecret.run(ctx))).toEqual(['auth.js:1']);
    expect(await knownLogin.run(ctx)).toEqual([]);
  });
});

describe('agentFileSecrets', () => {
  // Assembled here, so that this file holds no text that looks like a secret.
  const PASSWORD = ['Xk9', 'vQ2', 'mLp'].join('');
  const TOKEN = ['tk', '8fK2', 'pQ7x', 'Lm4Z', 'rT9w', 'Bv3N'].join('');
  const look = async (files: Files) => agentFileSecrets(hardcodedSecret, await graphOf(files));
  const allow = (...commands: string[]) => JSON.stringify({ permissions: { allow: commands.map((c) => `Bash(${c})`) } }, null, 2);
  const settings = '.claude/settings.local.json';

  const leaks: Record<string, [string, string, number]> = {
    'a database password in an allowed command': [settings, allow('npm test', `PGPASSWORD=${PASSWORD} psql -h db.example.com -U app`), 5],
    'a token in an allowed command': [settings, allow(`curl -H 'Authorization: Bearer ${TOKEN}' https://api.example.com/v1/me`), 4],
    'a password typed for a server': [settings, allow(`sshpass -p '${PASSWORD}' ssh deploy@203.0.113.9`), 4],
    'mysql, which takes the password without a space': [settings, allow(`mysql -h db.example.com -uapp -p${PASSWORD} shop`), 4],
    'an option with a token': [settings, allow(`vercel deploy --token ${TOKEN}`), 4],
    'an address with a password': ['.mcp.json', JSON.stringify({ mcpServers: { api: { command: 'npx', args: ['some-server', `https://app:${PASSWORD}@api.example.com/mcp`] } } }, null, 2), 7],
    'a setting of a server': ['.cursor/mcp.json', JSON.stringify({ mcpServers: { crm: { command: 'npx', env: { CRM_PASSWORD: PASSWORD } } } }, null, 2), 6],
    'a header': ['.vscode/mcp.json', JSON.stringify({ servers: { crm: { url: 'https://crm.example.com/mcp', headers: { Authorization: `Bearer ${TOKEN}` } } } }, null, 2), 6],
    'an argument list': ['.mcp.json', JSON.stringify({ mcpServers: { crm: { command: 'npx', args: ['-y', 'crm-mcp', '--api-key', TOKEN] } } }, null, 2), 9],
    'a runbook': ['.claude/commands/deploy.md', `# Deploy\n\nRun \`PGPASSWORD=${PASSWORD}${PASSWORD} psql -h db.acme-prod.net -U app\` first.\n`, 3],
    'TOML settings': ['.codex/config.toml', `[mcp_servers.crm.env]\nCRM_PASSWORD = "${PASSWORD}"\n`, 2],
    'TOML on one line': ['.codex/config.toml', `[mcp_servers.crm]\ncommand = "npx"\nenv = { CRM_URL = "https://crm.acme.io", CRM_PASSWORD = "${PASSWORD}" }\n`, 3],
    'TOML on one line, names in quotes': ['.codex/config.toml', `[mcp_servers.crm]\ncommand = "npx"\nenv = { "CRM_PASSWORD" = "${PASSWORD}" }\n`, 3],
    'a sign-in by curl': [settings, allow(`curl -X POST https://api.acme.io/login -d '{"email":"ceo@acme.io","password":"${PASSWORD}"}'`), 4],
    'a connection written in words': [settings, allow(`psql "host=db.acme.io user=app password=${PASSWORD} dbname=prod" -c "select 1"`), 4],
    'a program of the editor that signs in to another computer': ['.vscode/launch.json', JSON.stringify({ configurations: [{ name: 'api', type: 'node', env: { DB_HOST: 'db.acme.io', DB_PASSWORD: PASSWORD } }] }, null, 2), 8],
    'TOML': ['.codex/config.toml', `model = "x"\n[mcp_servers.crm]\nargs = ["--api-key", "x"]\ncommand = "crm --api-key ${TOKEN}"\n`, 4],
  };
  for (const [name, [file, text, line]] of Object.entries(leaks)) {
    it(name, async () => {
      const out = await look({ [file]: text });
      expect(placesOf(out)).toEqual([`${file}:${line}`]);
      expect(out[0]!.rule).toBe('hardcoded-secret');
      expect(`${out[0]!.message} ${out[0]!.fix}`).not.toMatch(new RegExp(`${PASSWORD}|${TOKEN}`));
    });
  }

  it('reports a file once, and says how many more there are', async () => {
    const out = await look({ [settings]: allow(`PGPASSWORD=${PASSWORD} psql -h db.example.com`, `mysql -h db.example.com -p${PASSWORD}`, `curl -H 'Authorization: Bearer ${TOKEN}' https://api.example.com`) });
    expect(out).toHaveLength(1);
    expect(out[0]!.message).toContain('2 more lines');
  });

  it('stays quiet about commands without a secret', async () => {
    const quiet = [
      'npm run test:*',
      'psql $DATABASE_URL',
      'PGPASSWORD=$PGPASSWORD psql -h db.example.com',
      'PGPASSWORD=$(op read op://vault/db/password) psql -h db.example.com',
      "curl -H 'Authorization: Bearer ${TOKEN}' https://api.example.com",
      "curl -H 'Authorization: Bearer your-token-goes-here-1' https://api.example.com",
      `curl -H 'Authorization: Bearer ${TOKEN}' http://localhost:3000/api/me`,
      `curl -H 'apikey: ${fakeJwt('anon')}' https://example.supabase.co/rest/v1/posts`,
      'psql postgresql://postgres:postgres@127.0.0.1:54322/postgres',
      `PGPASSWORD=${PASSWORD} psql -h localhost`,
      `PGPASSWORD=${PASSWORD} psql -U app`,
      'PGPASSWORD=postgres psql -h db',
      'docker exec db mysql -uroot -proot',
      'psql -p 5432 -h db.example.com',
      'docker run -p 3000:3000 app',
      'mysql -h db.example.com -p mydb',
      'git log --author=sam',
      'npx prettier --write src',
      `curl -X POST http://localhost:3000/api/login -d '{"email":"ceo@acme.io","password":"${PASSWORD}"}'`,
      `curl -X POST https://api.acme.io/login -d '{"email":"ceo@acme.io","password":"$PASSWORD"}'`,
      `curl -X POST https://api.acme.io/login -d '{"email":"ceo@acme.io","password":"wrong-password!"}'`,
      `docker run -e POSTGRES_PASSWORD=${PASSWORD} -p 5432:5432 postgres`,
      'llm --max-token 40960000000000000 --token-file ./tokens/service-account-01.txt',
      'docker login --username foo9 --password-stdin registry.example.com',
    ];
    for (const command of quiet) expect([command, placesOf(await look({ [settings]: allow(command) }))]).toEqual([command, []]);
  });

  it('stays quiet about local servers, development values and examples for people', async () => {
    const server = (url: string) => JSON.stringify({ servers: { crm: { url, headers: { Authorization: `Bearer ${TOKEN}` } } } }, null, 2);
    expect(await look({ '.vscode/mcp.json': server('http://localhost:3000/mcp') })).toEqual([]);
    expect(await look({ '.vscode/mcp.json': server('https://crm.example.com/mcp') })).toHaveLength(1);
    expect(await look({ '.vscode/launch.json': JSON.stringify({ configurations: [{ env: { SESSION_TOKEN: 'local-development-token-1', DB_PASSWORD: 'dev-password-1' } }] }, null, 2) })).toEqual([]);
    expect(await look({ '.vscode/launch.json': JSON.stringify({ configurations: [{ name: 'api', env: { DB_HOST: 'db', DB_PASSWORD: PASSWORD } }] }, null, 2) })).toEqual([]);
    expect(await look({ '.vscode/settings.json': JSON.stringify({ 'sqltools.connections': [{ server: 'localhost', port: 5432, username: 'app', password: PASSWORD }] }, null, 2) })).toEqual([]);
    // Keys that are made to be public, and values that the editor asks for
    expect(await look({ '.mcp.json': JSON.stringify({ mcpServers: { a: { command: 'npx', env: { NEXT_PUBLIC_FIREBASE_API_KEY: `AIza${TOKEN}`, POSTHOG_API_KEY: `phc_${TOKEN}`, ALGOLIA_SEARCH_API_KEY: TOKEN } } } }, null, 2) })).toEqual([]);
    expect(await look({ '.vscode/mcp.json': JSON.stringify({ servers: { a: { headers: { Authorization: 'Bearer ${input:github-token}' }, env: { API_TOKEN: '${env:API_TOKEN}' } } } }, null, 2) })).toEqual([]);
    expect(await look({ '.cursor/rules/api.mdc': `For example: \`curl -H 'Authorization: Bearer ${TOKEN}' https://api.example.com\`\n` })).toEqual([]);
    expect(await look({ '.claude/settings.json': JSON.stringify({ hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: 'npx prettier --write "$FILE"' }] }] } }, null, 2) })).toEqual([]);
  });

  it('leaves out files that are not committed, other files, and what the other patterns already find', async () => {
    const leak = allow(`PGPASSWORD=${PASSWORD} psql -h db.example.com`);
    expect(await look({ '.gitignore': '.claude/settings.local.json\n', [settings]: leak })).toEqual([]);
    expect(await look({ 'data/settings.json': leak })).toEqual([]);
    // Ignored by a rule that only this clone of the repository knows
    const graph = await graphOf({ [settings]: leak });
    expect(agentFileSecrets(hardcodedSecret, graph)).toHaveLength(1);
    execFileSync('git', ['init', '-q'], { cwd: graph.root, stdio: 'ignore' });
    writeFileSync(path.join(graph.root, '.git', 'info', 'exclude'), '.claude/settings.local.json\n');
    expect(agentFileSecrets(hardcodedSecret, graph)).toEqual([]);
    const url = `psql postgresql://app:${PASSWORD}@db.example.com/prod`;
    expect(scanTextForSecrets(url)).toHaveLength(1);
    expect(await look({ [settings]: allow(url) })).toEqual([]);
  });
});

describe('signing keys: a helper of the project with a name of its own', () => {
  cases({ 'package.json': PKG }, {
    'the second value is used when nothing is set': {
      'src/settings.js': `function pick(key, otherwise) {\n  const found = process.env[key];\n  return found === undefined ? otherwise : found;\n}\nmodule.exports = {\n  port: pick('PORT', 8080),\n  cookies: { key: pick('COOKIE_KEY', 'tangerine') }, // BUG\n};\n`,
      'src/app.js': `const session = require('express-session');\nconst settings = require('./settings');\napp.use(session({ secret: settings.cookies.key, resave: false }));\n`,
    },
    'quiet: the second value only explains the first, or is nothing': {
      'src/settings.js': `const demand = (key, why) => {\n  const found = process.env[key];\n  if (!found) throw new Error(key + ' is missing: ' + why);\n  return found;\n};\nconst maybe = (key, otherwise) => process.env[key] ?? otherwise;\nexports.jwtKey = demand('JWT_KEY', 'signs the tokens');\nexports.refreshKey = maybe('REFRESH_KEY', null);\nexports.issuer = maybe('ISSUER', 'tangerine');\n`,
      'src/tokens.js': `const jwt = require('jsonwebtoken');\nconst { jwtKey, refreshKey, issuer } = require('./settings');\nexports.issue = (id) => jwt.sign({ id }, jwtKey, { issuer });\nexports.refresh = (id) => jwt.sign({ id }, refreshKey, { issuer });\n`,
    },
  });
  cases({ 'requirements.txt': PY }, {
    'in Python': {
      'core/conf.py': `import os\n\ndef read(key, otherwise=None):\n    return os.environ.get(key, otherwise)\n\nTOKEN_SECRET = read("TOKEN_SECRET", "tangerine")  # BUG\nREGION = read("REGION", "eu")\n`,
      'core/tokens.py': `import jwt\nfrom core.conf import TOKEN_SECRET\n\ndef issue(user_id):\n    return jwt.encode({"sub": user_id}, TOKEN_SECRET, algorithm="HS256")\n`,
    },
  });
});

import { afterAll, describe, expect, it } from 'vitest';
import { cloudQuestions } from './cloud-review.js';
import { ProjectGraph } from './graph.js';
import { indexProject } from './indexer.js';
import { buildReview } from './review.js';
import { cleanupProjects, makeProject } from './test-helpers.js';

afterAll(cleanupProjects);
const asked = async (files: Record<string, string>): Promise<string[]> => {
  const root = makeProject(files);
  await indexProject(root);
  return cloudQuestions(ProjectGraph.load(root)).map((q) => `${q.file}:${q.line} ${q.what}`);
};

describe('middleware as the only check', () => {
  it('asks once, and not about routes that check for themselves', async () => {
    const route = (body: string) => `import { db } from '../../../lib/db';\nexport async function GET() {\n  ${body}return Response.json(await db.order.findMany());\n}\n`;
    const review = async (body: string) => {
      const root = makeProject({
        'package.json': '{ "dependencies": { "next": "16.5.2", "next-auth": "4.24.0" } }',
        'middleware.ts': "import { getToken } from 'next-auth/jwt';\nexport async function middleware(req: any) {\n  if (!(await getToken({ req }))) return Response.redirect(new URL('/login', req.url));\n}\nexport const config = { matcher: ['/api/:path*'] };\n",
        'lib/db.ts': 'export const db: any = {};\n',
        'app/api/orders/route.ts': route(body),
        'app/api/invoices/route.ts': route(body),
      });
      await indexProject(root);
      return buildReview(ProjectGraph.load(root)).filter((q) => q.file === 'middleware.ts').map((q) => `${q.line} ${q.why}`);
    };
    expect(await review('')).toEqual(['2 It is the only check for /api/invoices, /api/orders.']);
    expect(await review("const session = await getServerSession();\n  if (!session) return new Response('no', { status: 401 });\n  ")).toEqual([]);
  });
});

describe('cloudQuestions', () => {
  it('asks about permissions on everything, once', async () => {
    const policy = (resource: string) => `resource "aws_iam_role_policy" "app" {\n  role = "app"\n  policy = jsonencode({\n    Statement = [{\n      Effect = "Allow"\n      Action = ["s3:*"]\n      Resource = "${resource}"\n    }]\n  })\n}\n`;
    expect(await asked({ 'infra/main.tf': policy('*') + policy('*').replace('"app" {', '"two" {') })).toEqual(['infra/main.tf:6 the permission s3:* on everything']);
    expect(await asked({ 'infra/main.tf': policy('arn:aws:s3:::shop-uploads/*') })).toEqual([]);
  });

  it('asks about sign-in settings that let in more people than meant', async () => {
    const auth = (tail: string) => ({ 'src/auth.ts': `export const authority = 'https://login.microsoftonline.com/common';\n${tail}` });
    expect(await asked(auth(''))).toEqual(['src/auth.ts:1 the Microsoft sign-in']);
    expect(await asked(auth("export const ok = (claims: any) => ALLOWED.includes(claims.tid);\n"))).toEqual([]);
    expect(await asked({ 'src/auth.ts': 'export const options = {\n  providers: [Google({ allowDangerousEmailAccountLinking: true })],\n};\n' })).toEqual(['src/auth.ts:2 the sign-in setting allowDangerousEmailAccountLinking']);
  });

  it('asks about a database file on a host without a lasting disk', async () => {
    const app = (where: string) => ({ 'src/db.js': `const Database = require('better-sqlite3');\nmodule.exports = new Database('${where}');\n` });
    expect(await asked({ ...app('./data.db'), 'railway.json': '{}' })).toEqual(['src/db.js:2 the database file ./data.db']);
    expect(await asked({ ...app('./data.db'), 'fly.toml': 'app = "shop"\n[mounts]\n  destination = "/data"\n' })).toEqual([]);
    expect(await asked({ ...app('/data/shop.db'), 'railway.json': '{}' })).toEqual([]);
    expect(await asked(app('./data.db'))).toEqual([]);
    expect(await asked({ 'prisma/schema.prisma': 'datasource db {\n  provider = "sqlite"\n  url = "file:./dev.db"\n}\n', 'vercel.json': '{}' })).toEqual(['prisma/schema.prisma:3 the database file ./dev.db']);
  });
});

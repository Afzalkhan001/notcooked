// Every slop / hallucination rule has a bug case and a clean case.
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, findings } from '../test-helpers.js';

afterAll(cleanupProjects);

const at = (fs: { file: string; line: number }[]) => fs.map((f) => `${f.file}:${f.line}`).sort();
const PKG = JSON.stringify({ name: 'shop', dependencies: { react: '19.0.0', zod: '3.0.0', '@tanstack/react-query': '5.0.0' }, devDependencies: { '@types/lodash': '4.0.0' } });

describe('phantom-package', () => {
  it('flags undeclared npm and Python packages', async () => {
    const fs = await findings(
      {
        'package.json': PKG,
        'src/a.ts': `import { z } from 'zod';\nimport { magic } from 'react-super-auth-helper';\nconst x = require('left-pad-pro');\n`,
        'requirements.txt': 'fastapi==0.110\npyyaml\n',
        'api/main.py': `import os\nimport yaml\nimport requests\nfrom fastapi import FastAPI\n`,
      },
      ['phantom-package'],
    );
    expect(at(fs)).toEqual(['api/main.py:3', 'src/a.ts:2', 'src/a.ts:3']);
  });

  it('accepts declared packages, subpaths, @types, builtins, workspaces and import-name aliases', async () => {
    const fs = await findings(
      {
        'package.json': PKG,
        'packages/ui/package.json': JSON.stringify({ name: '@shop/ui', dependencies: { clsx: '2.0.0' } }),
        'packages/ui/src/b.tsx': `import clsx from 'clsx';\nimport { useQuery } from '@tanstack/react-query';\n`,
        'src/a.ts': `import fs from 'node:fs';\nimport path from 'path';\nimport { jsx } from 'react/jsx-runtime';\nimport _ from 'lodash';\nimport { Button } from '@shop/ui';\nimport x from 'virtual:icons';\n`,
        'requirements.txt': 'opencv-python\nPyYAML>=6\nscikit-learn\ngoogle-cloud-storage\n',
        'app/m.py': `import cv2, yaml\nfrom sklearn import svm\nfrom google.cloud import storage\nimport json, typing\nfrom . import helpers\n`,
        'app/helpers.py': '',
        'app/__init__.py': '',
      },
      ['phantom-package'],
    );
    expect(fs).toEqual([]);
  });

  it('skips files with no manifest at all', async () => {
    expect(await findings({ 'script.js': `import x from 'whatever';\n` }, ['phantom-package'])).toEqual([]);
  });
});

describe('missing-module', () => {
  it('flags relative, alias and Python imports of files that do not exist', async () => {
    const fs = await findings(
      {
        'tsconfig.json': `{\n  // comments are allowed\n  "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] }, },\n}\n`,
        'src/a.ts': `import { formatPrice } from './utils/formatPrice';\nimport { db } from '@/lib/database';\nimport { ok } from './real';\n`,
        'src/real.ts': 'export const ok = 1;\n',
        'pkg/__init__.py': '',
        'pkg/mod.py': 'from .helpers import thing\nfrom . import real\n',
        'pkg/real.py': '',
      },
      ['missing-module'],
    );
    expect(at(fs)).toEqual(['pkg/mod.py:1', 'src/a.ts:1', 'src/a.ts:2']);
  });

  it('resolves .js to .ts, index files, aliases and JSON', async () => {
    const fs = await findings(
      {
        'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
        'src/a.ts': `import { b } from './b.js';\nimport { c } from './c';\nimport data from './data.json';\nimport { d } from '@/d';\nimport './styles.css';\n`,
        'src/b.ts': 'export const b = 1;\n',
        'src/c/index.tsx': 'export const c = 1;\n',
        'src/d.ts': 'export const d = 1;\n',
        'src/data.json': '{}',
        'src/styles.css': '',
      },
      ['missing-module'],
    );
    expect(fs).toEqual([]);
  });
});

describe('missing-module before a build', () => {
  const alias = JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } });

  it('accepts build output and generated files that are not there yet', async () => {
    const fs = await findings(
      {
        '.gitignore': '/src/generated/\n*.gen.ts\nsettings.local.js\n*_pb2.py\n',
        'packages/ui/.gitignore': 'types\n',
        'tsconfig.json': alias,
        'scripts/run.mjs': "import { scan } from '../packages/core/dist/index.js';\nimport local from './settings.local.js';\n",
        'src/db.ts': "import { PrismaClient } from './generated/prisma/client';\nimport { PrismaClient as P } from '@/generated/prisma';\nimport { routeTree } from './routeTree.gen';\nimport type { Db } from './generated';\n",
        'packages/ui/src/a.ts': "import type { Theme } from '../types/theme';\n",
        'api/__init__.py': '',
        'api/main.py': 'from .orders_pb2 import Order\n',
      },
      ['missing-module'],
    );
    expect(at(fs)).toEqual([]);
  });

  it('still flags made-up files, also when compiled .js files are ignored or the build is there', async () => {
    const fs = await findings(
      {
        '.gitignore': '*.js\n*.js.map\n/generated/\n',
        'tsconfig.json': alias,
        'src/a.ts': "import { x } from './helper.js';\nimport { y } from './helper';\nimport { z } from '@/lib/money';\nimport { g } from './generated/client';\n",
        'dist/index.js': 'export const real = 1;\n',
        'scripts/run.mjs': "import { real } from '../dist/index.mjs';\nimport { gone } from '../dist/gone.mjs';\n",
      },
      ['missing-module'],
    );
    expect(at(fs)).toEqual(['scripts/run.mjs:1', 'scripts/run.mjs:2', 'src/a.ts:1', 'src/a.ts:2', 'src/a.ts:3', 'src/a.ts:4']);
  });
});

describe('missing-export', () => {
  it('flags names a module does not export', async () => {
    const fs = await findings(
      {
        'src/utils.ts': 'export function formatCurrency(n: number) { return n; }\nexport const TAX = 0.2;\n',
        'src/a.ts': `import { formatPrice, TAX } from './utils';\nimport utils from './utils';\n`,
        'app/__init__.py': '',
        'app/models.py': 'class User:\n    pass\n',
        'app/views.py': 'from .models import Usr\n',
      },
      ['missing-export'],
    );
    expect(at(fs)).toEqual(['app/views.py:1', 'src/a.ts:1', 'src/a.ts:2']);
  });

  it('follows re-exports and accepts types, defaults, submodules and CommonJS', async () => {
    const fs = await findings(
      {
        'src/index.ts': `export * from './math';\nexport { default as Button, type Props } from './Button';\n`,
        'src/math.ts': 'export function add() {}\nexport interface Sum { n: number }\nexport type Op = 1;\nexport enum Mode { A }\n',
        'src/Button.tsx': 'export interface Props {}\nexport default function Button() { return null; }\n',
        'src/legacy.js': 'module.exports = { old: 1 };\n',
        'src/a.ts': `import { add, Sum, Op, Mode, Button, Props } from './index';\nimport B from './Button';\nimport { old } from './legacy';\n`,
        'app/__init__.py': 'from .models import User\n',
        'app/models.py': 'class User:\n    pass\nVERSION = 1\n',
        'app/sub/__init__.py': '',
        'app/views.py': 'from .models import User, VERSION\nfrom . import sub\nfrom app import User as U\n',
      },
      ['missing-export'],
    );
    expect(fs).toEqual([]);
  });
});

describe('oversized-file', () => {
  it('uses the configured limit', async () => {
    const big = Array.from({ length: 30 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n';
    const fs = await findings(
      { 'notcooked.config.json': JSON.stringify({ rules: { 'oversized-file': { maxLines: 20 } } }), 'src/big.ts': big, 'src/small.ts': 'export const a = 1;\n' },
      ['oversized-file'],
    );
    expect(at(fs)).toEqual(['src/big.ts:1']);
  });
});

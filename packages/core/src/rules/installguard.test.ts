// Protection of npm and pnpm that the project switches off.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { cleanupProjects, makeProject } from '../test-helpers.js';
import { installGuardOff } from './installguard.js';

afterAll(cleanupProjects);

const at = async (files: Record<string, string>) => {
  const root = makeProject(files);
  await indexProject(root);
  return (await installGuardOff.run({ graph: ProjectGraph.load(root), setting: {}, online: false })).map((f) => `${f.file}:${f.line} ${f.severity}`).sort();
};

describe('install-guard-off', () => {
  it('finds protection that is switched off', async () => {
    expect(await at({ '.npmrc': 'engine-strict=true\ndangerously-allow-all-scripts=true\n' })).toEqual(['.npmrc:2 medium']);
    expect(await at({ '.npmrc': 'strict-ssl = false\n' })).toEqual(['.npmrc:1 medium']);
    expect(await at({ 'apps/web/.npmrc': 'registry=http://registry.example.com/\n' })).toEqual(['apps/web/.npmrc:1 medium']);
    expect(await at({ '.npmrc': '@acme:registry="http://203.0.113.9:4873"\n' })).toEqual(['.npmrc:1 medium']);
    expect(await at({ 'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\ndangerouslyAllowAllBuilds: true\nminimumReleaseAge: 0\n" })).toEqual(['pnpm-workspace.yaml:3 medium', 'pnpm-workspace.yaml:4 medium']);
    expect(await at({ 'pnpm-workspace.yaml': 'strictSsl: false\nregistries:\n  default: http://registry.example.com/\n' })).toEqual(['pnpm-workspace.yaml:1 medium', 'pnpm-workspace.yaml:3 medium']);
  });

  it('accepts lists of allowed packages, safe values and nothing at all', async () => {
    for (const text of [
      "packages:\n  - 'apps/*'\n",
      'allowBuilds:\n  esbuild: true\n  sharp: true\n',
      'onlyBuiltDependencies:\n  - esbuild\n',
      'minimumReleaseAge: 1440\n',
      'minimumReleaseAge: 4320\nminimumReleaseAgeExclude:\n  - "@acme/*"\n',
      'dangerouslyAllowAllBuilds: false\n',
      '# dangerouslyAllowAllBuilds: true\npackages: []\n',
      'registries:\n  default: https://registry.npmjs.org/\n',
      'catalog:\n  minimumReleaseAge: 0\n',
    ])
      expect([text, await at({ 'pnpm-workspace.yaml': text })]).toEqual([text, []]);
    for (const text of [
      'registry=https://registry.npmjs.org/\n',
      'strict-ssl=true\n',
      '; strict-ssl=false\n',
      '# dangerously-allow-all-scripts=true\n',
      'registry=http://localhost:4873/\n',
      'registry=http://verdaccio:4873/\n',
      'registry=http://nexus.corp.internal/npm/\n',
      'ignore-scripts=false\nlegacy-peer-deps=true\n',
      '//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n',
      'registry=${NPM_REGISTRY}\n',
      'allow-scripts=esbuild\n',
    ])
      expect([text, await at({ '.npmrc': text })]).toEqual([text, []]);
    expect(await at({ 'package.json': '{ "name": "app" }', 'docs/pnpm.md': 'dangerouslyAllowAllBuilds: true\n', 'tests/fixtures/old/.npmrc': 'strict-ssl=false\n' })).toEqual([]);
  });
});

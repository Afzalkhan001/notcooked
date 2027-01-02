// Protection of npm and pnpm against bad packages that the project switches off for everyone who installs it.
import path from 'node:path';
import { get, isFalse, isTrue, readYaml, walk } from '../parse/config.js';
import type { Finding } from '../types.js';
import { isTestPath } from '../util.js';
import { addresses, isShady } from './addresses.js';
import { finding, type Rule } from './rule.js';

const SCRIPTS = 'Every package that gets installed may run its own commands on your computer. npm and pnpm hold those back, because that is how most bad packages steal keys, and this line lets all of them through.';
const NO_CHECK = 'The address of the package registry is no longer checked. Anyone on the same network can pretend to be the registry and hand you changed packages.';
const OPEN_LINE = 'Packages come over a line without encryption. Anyone on the way can hand you changed packages, which then run on your computer.';

export const installGuardOff: Rule = {
  id: 'install-guard-off',
  family: 'security',
  severity: 'medium',
  title: 'Protection against bad packages switched off',
  description: 'npm and pnpm stop install scripts of packages nobody approved, wait before they use a brand new version, and check the registry. A setting in the project switches that off for everyone.',
  run({ graph }) {
    const out: Finding[] = [];
    for (const [rel, f] of graph.files) {
      if (f.ignored || isTestPath(rel)) continue;
      const base = path.posix.basename(rel);
      const add = (line: number, message: string, fix: string) => out.push(finding(this, rel, line, message, fix));
      const shady = (value: string) => addresses(value).some(isShady);
      if (base === '.npmrc') {
        graph.read(rel).split('\n').forEach((text, i) => {
          const [, key = '', value = ''] = /^\s*([^\s;#=][^=]*?)\s*=\s*["']?(.*?)["']?\s*$/.exec(text) ?? [];
          if (key === 'dangerously-allow-all-scripts' && value === 'true') add(i + 1, SCRIPTS, 'Delete this line. Then approve only the packages that need it, under `allowScripts` in package.json.');
          if (key === 'strict-ssl' && value === 'false') add(i + 1, NO_CHECK, 'Delete this line. If your company has its own certificate, name its file with `cafile=` in your own .npmrc.');
          if (/^(?:@[\w.-]+:)?registry$/.test(key) && shady(value)) add(i + 1, OPEN_LINE, 'Write `https://` in the address. If the server cannot do that yet, put it behind one that can.');
        });
      } else if (base === 'pnpm-workspace.yaml') {
        const doc = readYaml(graph.read(rel))[0];
        // Only settings at the top count. `get` would also accept `dangerously_allow_all_builds`, which pnpm does not know.
        const top = (key: string) => doc?.map?.get(key);
        const scripts = top('dangerouslyAllowAllBuilds');
        if (isTrue(scripts)) add(scripts!.line, SCRIPTS, 'Delete this line. Then name only the packages that need it under `allowBuilds`, for example `esbuild: true`. `pnpm approve-builds` asks you for each.');
        const age = top('minimumReleaseAge');
        if (age?.text === '0') add(age.line, 'New versions of packages are installed the minute they come out. pnpm waits a day by default, because most bad versions are found and removed within hours.', 'Delete this line. If one package has to be new at once, name only that one under `minimumReleaseAgeExclude`.');
        const ssl = top('strictSsl');
        if (isFalse(ssl)) add(ssl!.line, NO_CHECK, 'Delete this line. If your company has its own certificate, name its file with `cafile` in your own settings.');
        const registries = get(doc, 'registries');
        for (const { node } of registries ? walk(registries) : []) if (shady(node.text ?? '')) add(node.line, OPEN_LINE, 'Write `https://` in the address. If the server cannot do that yet, put it behind one that can.');
      }
    }
    return out;
  },
};

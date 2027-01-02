// The scan step of the GitHub Action: a SARIF file of everything for code scanning, a job summary,
// and a pass or fail that in pull requests counts only the findings the branch adds.
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';

const { NOTCOOKED, PROJECT = '.', FAIL_ON = 'high', BASE, OUT = '.', GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
if (!NOTCOOKED) throw new Error('NOTCOOKED is not set.');

function notcooked(...args) {
  const r = spawnSync(process.execPath, [NOTCOOKED, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 256 * 1024 * 1024 });
  if (r.error) throw r.error;
  return r;
}
const output = (name, value) => GITHUB_OUTPUT && appendFileSync(GITHUB_OUTPUT, `${name}=${value}\n`);
const stop = (r) => {
  if (r.status === 2) process.exit(2); // NotCooked already said why
};

const sarif = path.join(OUT, 'notcooked.sarif');
stop(notcooked('scan', PROJECT, '--format', 'sarif', '-o', sarif, '--fail-on', 'none'));

const base = BASE ? ['--base', BASE] : [];
const json = path.join(OUT, 'notcooked.json');
const gate = notcooked('scan', PROJECT, '--format', 'json', '-o', json, '--fail-on', FAIL_ON, ...base);
stop(gate);
const result = JSON.parse(readFileSync(json, 'utf8'));

const md = notcooked('report', PROJECT, '--format', 'md', '-o', '-', '--title', BASE ? 'NotCooked: new in this pull request' : 'NotCooked', ...base).stdout;
if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, md.slice(0, 900_000));

// Annotations show next to the changed lines. `%`, newlines and separators are escaped as GitHub requires.
const data = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const prop = (s) => data(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
const where = (f) => path.posix.join(PROJECT.replace(/\\/g, '/'), f);
for (const f of result.findings.slice(0, 50)) {
  const level = f.severity === 'critical' || f.severity === 'high' ? 'error' : f.severity === 'medium' ? 'warning' : 'notice';
  console.log(`::${level} file=${prop(where(f.file))},line=${f.line},title=${prop(`NotCooked: ${f.rule}`)}::${data(`${f.message}\nFix: ${f.fix}`)}`);
}
console.log(`Score ${result.score}/100${BASE ? ' for the whole project' : ''}, ${result.findings.length} ${BASE ? 'new ' : ''}finding(s)${result.baselined ? `, ${result.baselined} older (${result.older.critical} critical, ${result.older.high} high)` : ''}`);

output('score', result.score);
output('findings', result.findings.length);
output('sarif', sarif);
output('exit', gate.status ?? 1);

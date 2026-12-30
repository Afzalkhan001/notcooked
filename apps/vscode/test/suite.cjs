// Runs inside VS Code's extension host. No test framework: each check throws on failure.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const vscode = require('vscode');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, get, ms = 30_000) {
  const start = Date.now();
  for (;;) {
    const v = await get();
    if (v) return v;
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

/** Code actions for a range. VS Code cancels requests made while a just-opened file is still syncing, so retry. */
async function codeActions(uri, range) {
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: false });
  let last;
  for (let i = 0; i < 20; i++) {
    try {
      const actions = await vscode.commands.executeCommand('vscode.executeCodeActionProvider', uri, range);
      if (actions && actions.some((a) => a.title.startsWith('NotCooked:'))) return actions;
      last = new Error(`no NotCooked actions yet: ${(actions || []).map((a) => a.title).join(' | ')}`);
    } catch (err) {
      last = err;
    }
    await sleep(250);
  }
  throw last;
}

const results = [];
async function check(name, fn) {
  const start = Date.now();
  try {
    await fn();
    results.push(`  ok   ${name} (${Date.now() - start} ms)`);
  } catch (err) {
    results.push(`  FAIL ${name}: ${err && err.stack ? err.stack : err}`);
    throw err;
  }
}

exports.run = async function run() {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const file = (rel) => vscode.Uri.file(path.join(root, rel));
  const notcooked = (...args) =>
    execFileSync('node', [path.join(process.env.NOTCOOKED_REPO, 'packages/cli/dist/index.js'), ...args, '-C', root], { encoding: 'utf8', env: { ...process.env, NOTCOOKED_AGENT: 'claude:vscode-test' } });
  let api;
  try {
    await check('activates in a folder with notcooked.config.json', async () => {
      const ext = vscode.extensions.getExtension('notcooked.notcooked-vscode');
      assert.ok(ext, 'extension not found');
      api = await ext.activate();
      assert.ok(api.client(), 'language client did not start');
    });

    let notcookedDiags;
    await check('findings appear in the Problems panel', async () => {
      notcookedDiags = await until('NotCooked diagnostics', () => {
        const all = vscode.languages.getDiagnostics().flatMap(([uri, ds]) => ds.filter((d) => d.source === 'notcooked').map((d) => ({ uri, d })));
        // Findings arrive file by file; the next checks need a serious one in a .ts file.
        return all.some((x) => x.d.severity === vscode.DiagnosticSeverity.Error && x.uri.fsPath.endsWith('.ts')) ? all : undefined;
      });
      const rules = new Set(notcookedDiags.map((x) => x.d.code));
      results.push(`       ${notcookedDiags.length} findings, rules: ${[...rules].sort().join(', ')}`);
      assert.ok(notcookedDiags.some((x) => x.d.severity === vscode.DiagnosticSeverity.Error), 'no errors among findings');
    });

    await check('status reports a score', async () => {
      const s = await until('a score', () => api.status().find((x) => x.score !== undefined));
      results.push(`       score ${s.score}: ${JSON.stringify(s.counts)}`);
      assert.ok(s.score < 100);
    });

    await check('quick fix copies agent-ready instructions', async () => {
      const { uri, d } = notcookedDiags.find((x) => x.d.severity === vscode.DiagnosticSeverity.Error && x.uri.fsPath.endsWith('.ts'));
      const asked = Date.now();
      const own = await api.client().sendRequest('textDocument/codeAction', { textDocument: { uri: uri.toString() }, range: d.range, context: { diagnostics: [] } });
      results.push(`       NotCooked's own answer: ${own ? own.length : 0} actions in ${Date.now() - asked} ms`);
      const actions = await codeActions(uri, d.range);
      const copy = actions.find((a) => a.title === 'NotCooked: copy fix instructions for an AI agent');
      assert.ok(copy, `no copy action among: ${actions.map((a) => a.title).join(' | ')}`);
      assert.ok(actions.some((a) => a.title.startsWith('NotCooked: suppress')), 'no suppress action');
      await vscode.commands.executeCommand(copy.command.command, ...copy.command.arguments);
      const clip = await vscode.env.clipboard.readText();
      assert.match(clip, /How to fix:/);
    });

    await check('an agent’s claim shows in the view and as an Explorer badge', async () => {
      notcooked('claim', 'lib/', '-r', 'refactor lib', '--agent', 'claude:vscode-test');
      const other = await until('the agent claim', () => api.claims.others().find((c) => c.agent === 'claude:vscode-test'));
      assert.deepEqual(other.paths, ['lib/']);
      const libFile = (await vscode.workspace.findFiles('lib/**/*.ts', null, 1))[0];
      assert.ok(libFile, 'no file under lib/');
      const deco = api.claims.provideFileDecoration(libFile);
      assert.equal(deco && deco.badge, 'AI');
      assert.equal(api.claims.provideFileDecoration(file('package.json')), undefined);
      const items = api.claims.getChildren();
      assert.ok(items.some((n) => n.claim.agent === 'claude:vscode-test'), 'not in the Agents at Work tree');
    });

    await check('editing a file claims it for the person', async () => {
      const doc = await vscode.workspace.openTextDocument(file('package.json'));
      const editor = await vscode.window.showTextDocument(doc);
      await editor.edit((e) => e.insert(new vscode.Position(0, 0), ' '));
      const mine = await until('the editor claim', async () => {
        const r = await api.client().sendRequest('notcooked/claims', {});
        return r.claims.find((c) => c.mine && c.paths.includes('package.json'));
      });
      assert.equal(mine.auto, true);
      // An agent is now refused.
      const out = (() => {
        try {
          return notcooked('claim', 'package.json', '-r', 'bump deps', '--agent', 'claude:vscode-test');
        } catch (e) {
          return String(e.stdout || '') + String(e.stderr || '');
        }
      })();
      assert.match(out, /held|claimed|conflict/i);
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    });

    await check('the Project Brain view lists decisions', async () => {
      notcooked('decide', 'Store money in cents', '-r', 'Avoids float rounding');
      const decisions = await until('the decision', () => api.brain.getChildren().find((n) => n.label === 'Decisions'));
      assert.ok(decisions.children.some((n) => n.label === 'Store money in cents'), JSON.stringify(decisions));
    });

    await check('context for a task comes back from the server', async () => {
      const r = await api.client().sendRequest('notcooked/context', { task: 'only the order owner may pay for an order', budget: 3000 });
      assert.ok(r.files.length > 0);
      results.push(`       ${r.tokens} tokens from ${r.files.join(', ')}`);
    });

    await check('a fixed file clears its findings', async () => {
      const envDiag = await until('the .env finding', () => vscode.languages.getDiagnostics(file('.env.local')).find((d) => d.code === 'env-not-ignored'));
      const actions = await codeActions(file('.env.local'), envDiag.range);
      const fix = actions.find((a) => a.title.includes('to .gitignore'));
      assert.ok(fix && fix.edit && fix.command, 'no .gitignore fix');
      // What VS Code does when you pick the quick fix: apply the edit, then run its command.
      assert.ok(await vscode.workspace.applyEdit(fix.edit));
      await vscode.commands.executeCommand(fix.command.command, ...fix.command.arguments);
      const onDisk = require('node:fs').readFileSync(path.join(root, '.gitignore'), 'utf8');
      assert.match(onDisk, /^\/\.env\.local$/m, `.gitignore on disk:\n${onDisk}`);
      try {
        await until('the finding to clear', () => !vscode.languages.getDiagnostics(file('.env.local')).some((d) => d.code === 'env-not-ignored'), 10_000);
      } catch (err) {
        const status = await api.client().sendRequest('notcooked/scan', {});
        const still = vscode.languages.getDiagnostics(file('.env.local')).map((d) => d.code);
        throw new Error(`${err.message}; after an explicit scan: ${JSON.stringify(status)}; .env.local now has ${still.join(', ')}`);
      }
    });
  } finally {
    // VS Code can close before its console output arrives, so the results also go to a file.
    const report = `\nNotCooked extension in VS Code ${vscode.version}:\n${results.join('\n')}\n`;
    if (process.env.NOTCOOKED_RESULTS) require('node:fs').writeFileSync(process.env.NOTCOOKED_RESULTS, report);
    else console.log(report);
  }
};

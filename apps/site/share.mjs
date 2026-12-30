// Redraws src/share.png, the 1200 by 630 picture shown when someone shares a link. Run it after a build, when the
// sample shop's findings or the look have changed: node apps/site/share.mjs, then build again.
// It takes the picture with the Chrome or Edge on this computer. Set CHROME if yours is somewhere else.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mark } from './src/html.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, 'dist');
const chrome = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => p && existsSync(p));
if (!chrome) throw new Error('Chrome was not found. Set CHROME to its path.');

const home = existsSync(path.join(dist, 'index.html')) ? readFileSync(path.join(dist, 'index.html'), 'utf8') : '';
const shop = /<script type="application\/json" id="shop">.*?<\/script>/s.exec(home)?.[0];
if (!shop) throw new Error('Build the site first: npm run build -w notcooked-site');

const work = mkdtempSync(path.join(tmpdir(), 'notcooked-share-'));
const file = path.join(work, 'share.html');
// The share class makes motion.js draw one still picture. The script is written into the page because a browser does
// not load a module from a file on disk.
writeFileSync(file, `<!DOCTYPE html><html class="share"><meta charset="utf-8"><base href="${pathToFileURL(dist).href}/"><link rel="stylesheet" href="style.css"><style>
* { animation: none !important; transition: none !important; }
body { width: 1200px; height: 630px; overflow: hidden; }
.brand { position: absolute; left: 56px; top: 40px; font-size: 36px; } .brand svg { width: 38px; height: 38px; }
h1 { position: absolute; left: 54px; bottom: 44px; font-size: 100px; z-index: 2; }
</style><canvas id="stage" data-blocks="1,1" data-past="1"></canvas>${shop}<section data-scene="drum" data-ground="ink"></section>
<p class="brand">${mark}NotCooked</p><h1>AI wrote your app.<br>Are you cooked?</h1>
<script type="module">${readFileSync(path.join(dist, 'shaders.js'), 'utf8').replaceAll('export const', 'const')}${readFileSync(path.join(dist, 'motion.js'), 'utf8').replace(/^import .*$/m, '')}</script></html>`);
try {
  execFileSync(chrome, ['--headless=new', '--enable-unsafe-swiftshader', '--hide-scrollbars', '--allow-file-access-from-files', `--user-data-dir=${path.join(work, 'profile')}`, '--window-size=1200,630', '--virtual-time-budget=5000', `--screenshot=${path.join(here, 'src', 'share.png')}`, pathToFileURL(file).href], { stdio: 'ignore', timeout: 60_000 });
  console.log('Wrote apps/site/src/share.png');
} finally {
  // Chrome can hold its profile open for a moment on Windows.
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

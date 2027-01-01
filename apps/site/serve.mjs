// Shows the built site on this computer only: npm run preview -w notcooked-site
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist');
const port = Number(process.env.PORT ?? 4173);
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain', '.xml': 'application/xml', '.zip': 'application/zip' };

createServer((req, res) => {
  const name = path.basename(new URL(req.url ?? '/', 'http://localhost').pathname) || 'index.html';
  const file = path.join(dist, name);
  const found = existsSync(file) && statSync(file).isFile();
  res.writeHead(found ? 200 : 404, { 'Content-Type': TYPES[path.extname(found ? file : '.html')] ?? 'application/octet-stream' });
  createReadStream(found ? file : path.join(dist, '404.html')).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));

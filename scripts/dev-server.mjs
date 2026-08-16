// Tiny static file server used only for manual verification of dist/index.html
// in a real http:// origin (so localStorage etc. behave like a real deployment).
// Not needed for actual use: the built file works fine opened directly (file://).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, '..', 'dist');
const port = 8934;

http
  .createServer((req, res) => {
    const filePath = path.join(distDir, 'index.html');
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404);
        res.end('Not found. Run `node build.mjs` first.');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(data);
    });
  })
  .listen(port, '127.0.0.1', () => {
    console.log(`Serving dist/index.html at http://127.0.0.1:${port}/`);
  });

// Builds dist/index.html: a single self-contained file with parser.js,
// renderer.js and ui.js inlined into one <script>. No bundler dependency -
// this is a plain string-concatenation build, run with `node build.mjs`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.join(__dirname, p), 'utf8');

// Turns `export function foo` / `export class Foo` / `export const foo` into
// plain top-level declarations so the result is valid as a classic (non-module)
// <script>, which is what lets dist/index.html work when opened via file://
// without hitting module CORS restrictions.
const stripExports = (code) => code.replace(/^export\s+/gm, '');

const parserSrc = stripExports(read('src/parser.js'));
const rendererSrc = stripExports(read('src/renderer.js'));
const uiSrc = read('src/ui.js');
const template = read('src/index.template.html');

const bundle = [
  "'use strict';",
  '// ==== src/parser.js (inlined, exports stripped) ====',
  parserSrc,
  '// ==== src/renderer.js (inlined, exports stripped) ====',
  rendererSrc,
  '// ==== src/ui.js ====',
  uiSrc,
].join('\n\n');

if (!template.includes('/*__BUNDLE__*/')) {
  throw new Error('src/index.template.html is missing the /*__BUNDLE__*/ placeholder');
}
const output = template.replace('/*__BUNDLE__*/', () => bundle);

const outDir = path.join(__dirname, 'dist');
fs.mkdirSync(outDir, { recursive: true });
const outPath = path.join(outDir, 'index.html');
fs.writeFileSync(outPath, output, 'utf8');
console.log(`Built ${path.relative(__dirname, outPath)} (${(output.length / 1024).toFixed(1)} KB)`);

// Also drop a friendly-named copy at the project root: this is the file a
// non-technical user should actually double-click (see 起動.bat), so it
// shouldn't require knowing that a "dist" folder exists.
const LAUNCH_FILENAME = 'MyBatis SQL展開ツール.html';
const launchPath = path.join(__dirname, LAUNCH_FILENAME);
fs.writeFileSync(launchPath, output, 'utf8');
console.log(`Built ${LAUNCH_FILENAME} (same content, project root)`);

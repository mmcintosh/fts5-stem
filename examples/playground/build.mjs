// Builds the page into dist/ here, from the package built at the top (`pnpm build` first).
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
rmSync(here('dist'), { recursive: true, force: true });
mkdirSync(here('dist'));
for (const file of ['index.html', 'style.css', 'icon.svg', '_headers']) cpSync(here(`src/${file}`), here(`dist/${file}`));
for (const dir of ['photos', 'translations']) cpSync(here(`src/${dir}`), here(`dist/${dir}`), { recursive: true });
cpSync(fileURLToPath(import.meta.resolve('@sqlite.org/sqlite-wasm/sqlite3.wasm')), here('dist/sqlite3.wasm'));
await build({ entryPoints: [here('src/app.js')], outfile: here('dist/app.js'), bundle: true, minify: true, format: 'esm', target: 'es2023', legalComments: 'none' });

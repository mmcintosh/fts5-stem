// Builds dist/: ESM (shared chunks, so the base stemmer is in one place) and CommonJS (one file per
// entry point), declarations from tsc as .d.ts and .d.cts, and the Snowball and Apache licences next to the code.
import { execFileSync } from 'node:child_process';
import { copyFileSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';

const root = new URL('..', import.meta.url).pathname;
const dist = join(root, 'dist');
rmSync(dist, { recursive: true, force: true });

const entryPoints = ['src/index.ts', 'src/all.ts', 'src/stopwords.ts', 'src/postgres.ts', 'src/mysql.ts', 'src/internals.ts', ...readdirSync(join(root, 'src/languages')).map((f) => `src/languages/${f}`)];
const common = {
  absWorkingDir: root,
  entryPoints,
  outbase: 'src',
  outdir: 'dist',
  bundle: true,
  platform: 'neutral',
  target: 'es2022',
  legalComments: 'inline',
  logLevel: 'warning',
};
await build({ ...common, format: 'esm', splitting: true, chunkNames: 'chunks/[name]-[hash]' });

// esbuild's code splitting can leave a bare `import "./chunks/x.js"` in an entry point (all.js
// gets one for the base stemmer). With "sideEffects": false, a consumer's esbuild, Wrangler
// included, warns that it ignores it. It is redundant when another file imports the chunk by name,
// so remove it, and fail the build if that is ever not the case.
const walkFiles = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walkFiles(join(d, f)) : [join(d, f)]));
const esm = new Map(walkFiles(dist).filter((f) => f.endsWith('.js')).map((f) => [f, readFileSync(f, 'utf8')]));
const BARE = /^import "((?:\.\.?\/)+chunks\/[^"]+)";\n/gm;
for (const [file, src] of esm) {
  const bare = [...src.matchAll(BARE)].map((m) => m[1].split('/').pop());
  if (!bare.length) continue;
  for (const chunk of bare) {
    const byName = new RegExp(`\\} from "[^"]*/${chunk.replaceAll('.', '\\.')}";`);
    const named = [...esm].some(([f, s]) => f !== file && byName.test(s));
    if (!named) throw new Error(`${file}: bare import of ${chunk}, which no other file imports by name`);
  }
  writeFileSync(file, src.replace(BARE, ''));
}
await build({ ...common, format: 'cjs', outExtension: { '.js': '.cjs' } });

execFileSync('tsc', ['-p', 'tsconfig.build.json'], { cwd: root, stdio: 'inherit' });

// Sources use extensionless imports. Declarations get explicit ones, and a .d.cts copy for require.
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const withExt = (src, ext) =>
  src.replace(/(from\s+|import\()(["'])(\.{1,2}\/[^"']+?)\2/g, (m, pre, q, spec) =>
    /\.(js|cjs|mjs|json)$/.test(spec) ? m : `${pre}${q}${spec}${ext}${q}`);
for (const file of walk(dist).filter((f) => f.endsWith('.d.ts'))) {
  const src = readFileSync(file, 'utf8');
  writeFileSync(file, withExt(src, '.js'));
  writeFileSync(file.replace(/\.d\.ts$/, '.d.cts'), withExt(src, '.cjs'));
}
copyFileSync(join(root, 'src/snowball/LICENSE.snowball'), join(dist, 'LICENSE.snowball'));
copyFileSync(join(root, 'src/ported/LICENSE.apache'), join(dist, 'LICENSE.apache'));
copyFileSync(join(root, 'src/ported/NOTICE'), join(dist, 'NOTICE'));
console.log('built dist/');

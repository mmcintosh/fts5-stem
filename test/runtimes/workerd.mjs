// The built package in workerd, through Miniflare: D1 and Durable Object SQLite, and the same
// analyzer output as Node. Run after `pnpm build`: node test/runtimes/workerd.mjs
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { expectations } from './expect.mjs';
import { hashes } from './hashes.mjs';

const dir = mkdtempSync(join(tmpdir(), 'fts5-stem-workerd-'));
const script = join(dir, 'worker.js');
await build({
  entryPoints: [new URL('./worker.mjs', import.meta.url).pathname],
  bundle: true, format: 'esm', platform: 'neutral', outfile: script, logLevel: 'warning',
});
const mf = new Miniflare({
  telemetry: { enabled: false },
  workers: [{
    config: {
      name: 'search',
      compatibilityDate: '2026-07-01',
      manifest: {
        mainModule: 'worker.js',
        modulesRoot: dir,
        modules: { 'worker.js': { type: 'esm', contents: readFileSync(script, 'utf8') } },
      },
      env: {
        DB: { type: 'd1', id: 'DB' },
        SEARCH: { type: 'durable-object', worker: 'search', exportName: 'Search' },
      },
      exports: { Search: { type: 'durable-object', storage: 'sqlite' } },
    },
  }],
});
let failed = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};
try {
  const response = await mf.dispatchFetch('http://localhost/');
  if (!response.ok) throw new Error(`worker returned ${response.status}: ${await response.text()}`);
  const result = await response.json();
  const node = hashes();
  check('workerd analyzes every language exactly as Node', Object.keys(node).filter((c) => node[c] !== result.hashes[c]), []);
  for (const [name, db] of [['D1', result.d1], ['Durable Object SQLite', result.durableObject]]) {
    for (const [what, got, want] of expectations(db)) check(`${name}: ${what}`, got, want);
  }
} finally {
  await mf.dispose();
  rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `workerd: ${failed} FAILED` : 'workerd: all passed');
process.exit(failed ? 1 : 0);

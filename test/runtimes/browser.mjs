// The built package in a browser: headless Chrome loads it as ES modules, as a bundler-free page
// would, and runs the same checks as the other runtimes with SQLite's official WebAssembly build
// (@sqlite.org/sqlite-wasm, which includes FTS5). Run after `pnpm build`:
//   node test/runtimes/browser.mjs
// Uses the Chrome installed on the machine (GitHub's Ubuntu runners have it), through
// playwright-core, which downloads no browser.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { expectations } from './expect.mjs';
import { hashes } from './hashes.mjs';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };
const PAGE = `<!doctype html><meta charset="utf-8"><script type="module">
import sqlite3InitModule from '/node_modules/@sqlite.org/sqlite-wasm/dist/index.mjs';
import { hashes } from '/test/runtimes/hashes.mjs';
import { check } from '/test/runtimes/worker.mjs';
try {
  const sqlite3 = await sqlite3InitModule();
  const db = new sqlite3.oo1.DB(':memory:');
  const sql = async (q, ...bind) => db.exec({ sql: q, bind: bind.length ? bind : undefined, rowMode: 'object', returnValue: 'resultRows' });
  // SQLite's WebAssembly build has its own API: a runner written by hand, as for any other client.
  const runner = {
    all: (q, params) => sql(q, ...params),
    run: (q, params) => sql(q, ...params),
    batch: (list) => db.transaction(() => { for (const s of list) db.exec({ sql: s.sql, bind: s.params }); }),
  };
  window.result = { sqlite: sqlite3.version.libVersion, userAgent: navigator.userAgent, hashes: hashes(), helpers: await check(sql, runner) };
} catch (error) {
  window.result = { error: String(error?.stack ?? error) };
}
</script>`;

// Serves the page and the repository's files (dist, test, node_modules), nothing outside it.
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
  const file = path.resolve(ROOT, `.${decodeURIComponent(url.pathname)}`);
  if (!file.startsWith(`${ROOT}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(fs.readFileSync(file));
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const browser = await chromium.launch({ channel: 'chrome' });
let failed = 0;
try {
  const page = await browser.newPage();
  page.on('pageerror', (error) => console.log(`page error: ${error.message}`));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.result, null, { timeout: 60_000 });
  const result = await page.evaluate(() => window.result);
  if (result.error) throw new Error(result.error);
  const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  };
  const node = hashes();
  const differ = Object.keys(node).filter((code) => result.hashes[code] !== node[code]);
  check('every language analyzes the fixture words as in Node', differ, []);
  for (const [name, value, want] of expectations(result.helpers)) check(`helpers: ${name}`, value, want);
  const chrome = result.userAgent.match(/Chrome\/[\d.]+/)?.[0] ?? result.userAgent;
  console.log(`${chrome}, SQLite ${result.sqlite} (WebAssembly): ${failed ? `${failed} FAILED` : 'all passed'}`);
} finally {
  await browser.close();
  server.close();
}
if (failed) process.exitCode = 1;

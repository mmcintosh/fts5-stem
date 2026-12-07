// node check.mjs URL: the runtime checks against real D1 and Cloudflare's own workerd, through the
// stage Worker. The same checks as the Miniflare test (test/runtimes/workerd.mjs), plus a comparison
// of the analyzer's output there with this machine's Node. Run after pnpm build at the top.
import fs from 'node:fs';
import { ANALYZER_VERSION } from '../../dist/index.js';
import { expectations } from '../../test/runtimes/expect.mjs';
import { hashes } from '../../test/runtimes/hashes.mjs';

const [url] = process.argv.slice(2);
if (!url) throw new Error('usage: node check.mjs URL');
const token = fs.readFileSync(new URL('.admin-token', import.meta.url), 'utf8').trim();
const response = await fetch(new URL('/api/check', url), { method: 'POST', headers: { authorization: `Bearer ${token}` } });
if (!response.ok) throw new Error(`check: ${response.status} ${await response.text()}`);
const result = await response.json();

let failed = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};
const node = hashes();
check('the deployed Worker runs this analyzer version', result.analyzer, ANALYZER_VERSION);
check("Cloudflare's workerd analyzes every language exactly as Node", Object.keys(node).filter((c) => node[c] !== result.hashes[c]), []);
for (const [what, got, want] of expectations(result.d1)) check(`D1: ${what}`, got, want);
console.log(failed ? `D1: ${failed} FAILED` : 'D1: all passed');
process.exit(failed ? 1 : 0);

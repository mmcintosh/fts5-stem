// Ties the analyzer's output to ANALYZER_VERSION. Every language's analyzeText over the fixture
// words (and their NFD forms) is hashed; test/fixtures/analyzer-golden.json records the hashes and
// the version they belong to. If the output changes, the version must change too, because an
// index built with the old stems no longer matches new queries.
//
// To record new hashes after a deliberate change: bump ANALYZER_VERSION in src/analyzer.ts, then
// run `UPDATE_GOLDEN=1 pnpm vitest run test/golden.test.ts`. It refuses while the version is the
// recorded one.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { languages } from '../src/all';
import { ANALYZER_VERSION, createAnalyzer } from '../src/index';

const fixture = new URL('./fixtures/snowball-sample.json', import.meta.url);
const goldenFile = new URL('./fixtures/analyzer-golden.json', import.meta.url);
const sample: Record<string, [string, string][]> = JSON.parse(readFileSync(fixture, 'utf8'));

const hashes: Record<string, string> = {};
for (const language of languages) {
  const analyzer = createAnalyzer(language);
  const words = (sample[language.algorithm] ?? []).map(([word]) => word);
  const output = words.flatMap((word) => [analyzer.analyzeText(word), analyzer.analyzeText(word.normalize('NFD'))]);
  hashes[language.code] = createHash('sha256').update(output.join('\n')).digest('hex').slice(0, 16);
}

it('analyzer output changes only with ANALYZER_VERSION', () => {
  const golden: { version: string; hashes: Record<string, string> } = JSON.parse(readFileSync(goldenFile, 'utf8'));
  const changed = Object.keys(hashes).filter((code) => hashes[code] !== golden.hashes[code]);
  if (process.env.UPDATE_GOLDEN) {
    if (changed.length && golden.version === ANALYZER_VERSION) {
      throw new Error(`Output changed for ${changed.join(', ')}: bump ANALYZER_VERSION before recording`);
    }
    writeFileSync(goldenFile, `${JSON.stringify({ version: ANALYZER_VERSION, hashes }, null, 2)}\n`);
    return;
  }
  expect(changed, `output changed for these languages; bump ANALYZER_VERSION and record (see the top of this file)`).toEqual([]);
  expect(golden.version, 'ANALYZER_VERSION changed: record the hashes (see the top of this file)').toBe(ANALYZER_VERSION);
});

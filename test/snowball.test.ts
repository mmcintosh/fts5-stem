// Every stemmer in src/snowball/ is checked against upstream Snowball's own
// expected output. tools/vendor-snowball.sh checks every word when it generates
// the files; this sample of about 1,000 words per language guards later changes.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dir = new URL('../src/snowball/', import.meta.url);
const sample: Record<string, [string, string][]> = JSON.parse(
  readFileSync(new URL('./fixtures/snowball-sample.json', import.meta.url), 'utf8'),
);
const shipped = readdirSync(dir)
  .filter((f) => f.endsWith('.js') && f !== 'base-stemmer.js')
  .map((f) => f.slice(0, -3))
  .sort();

describe('Snowball stemmers against upstream', () => {
  it('ships exactly the languages the fixture verifies', () => {
    // A stemmer added without verification, or a verified one dropped, fails here.
    expect(shipped).toEqual(Object.keys(sample).sort());
    expect(shipped).toHaveLength(35);
  });

  for (const lang of shipped) {
    it(`${lang} matches upstream's output`, async () => {
      const Stemmer = (await import(new URL(`${lang}.js`, dir).href)).default;
      const stemmer = new Stemmer();
      const pairs = sample[lang] ?? [];
      expect(pairs.length).toBeGreaterThanOrEqual(500);
      const wrong = pairs.filter(([word, stem]) => stemmer.stemWord(word) !== stem);
      expect(wrong.slice(0, 5), `${wrong.length} of ${pairs.length} differ`).toEqual([]);
    });
  }

  it('ships the Snowball licence next to the code', () => {
    const licence = readFileSync(new URL('LICENSE.snowball', dir), 'utf8');
    expect(licence).toContain('Copyright (c) 2001, Dr Martin Porter');
    expect(licence).toContain('Neither the name of the Snowball project');
  });
});

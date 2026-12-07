// Every stem the analyzer emits must be exactly one FTS5 token, or a tagged stem would be indexed
// as a tagged first piece plus untagged pieces that match other languages. Checked in a real FTS5
// table (node:sqlite) for every fixture word in every language, under the tokenizer the README
// documents.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { languages } from '../src/all';
import { createAnalyzer } from '../src/index';
import { hindi } from '../src/languages/hi';

const sample: Record<string, [string, string][]> = JSON.parse(
  readFileSync(new URL('./fixtures/snowball-sample.json', import.meta.url), 'utf8'),
);
const TOKENIZER = `unicode61 remove_diacritics 2 categories 'L* N* Co M*'`;

/** The tokens FTS5 makes of each stem, one stem per row. */
function tokenize(stems: string[], tokenizer: string): string[][] {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE VIRTUAL TABLE t USING fts5(s, tokenize = "${tokenizer.replaceAll('"', '""')}")`);
  db.exec(`CREATE VIRTUAL TABLE v USING fts5vocab(t, 'instance')`);
  const insert = db.prepare('INSERT INTO t(rowid, s) VALUES (?, ?)');
  for (const [i, stem] of stems.entries()) insert.run(i + 1, stem);
  const tokens: string[][] = stems.map(() => []);
  for (const row of db.prepare('SELECT doc, term FROM v ORDER BY doc, col, offset').all()) {
    tokens[Number(row.doc) - 1]?.push(String(row.term));
  }
  db.close();
  return tokens;
}

describe('one FTS5 token per stem', () => {
  for (const language of languages) {
    it(`${language.code}: every fixture stem is one token`, () => {
      const analyzer = createAnalyzer(language);
      const stems = (sample[language.algorithm] ?? []).flatMap(([word]) => analyzer.analyzeText(word).split(' ')).filter(Boolean);
      const tokens = tokenize(stems, TOKENIZER);
      const split = stems.filter((_, i) => tokens[i]?.length !== 1);
      expect(split.slice(0, 5), `${split.length} of ${stems.length} split`).toEqual([]);
    });
  }

  it('needs the categories option: the default tokenizer splits Hindi stems', () => {
    const stem = createAnalyzer(hindi).analyzeText('किताबें');
    expect(tokenize([stem], TOKENIZER)[0]).toHaveLength(1);
    expect(tokenize([stem], 'unicode61 remove_diacritics 2')[0]?.length).toBeGreaterThan(1);
  });
});

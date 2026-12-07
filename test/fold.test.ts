// foldDiacritics must fold exactly as FTS5 does: the MATCH builder and analyzeQuery use it to drop
// words and stems that FTS5 would treat as the same token. Folding more than FTS5 would drop a word
// FTS5 keeps apart (the old version folded Cyrillic й to и). Checked against FTS5's own tokens.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { foldDiacritics, TOKENIZER } from '../src/index';

function fts5Tokens(inputs: string[]): string[] {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE VIRTUAL TABLE t USING fts5(x, tokenize = "${TOKENIZER}")`);
  db.exec('CREATE VIRTUAL TABLE v USING fts5vocab(t, instance)');
  const insert = db.prepare('INSERT INTO t (rowid, x) VALUES (?, ?)');
  db.exec('BEGIN');
  for (const [i, s] of inputs.entries()) insert.run(i + 1, s);
  db.exec('COMMIT');
  const tokens = new Map<number, string>();
  for (const r of db.prepare('SELECT term, doc FROM v ORDER BY doc, offset').all()) {
    const doc = Number(r.doc);
    tokens.set(doc, (tokens.get(doc) ?? '') + String(r.term));
  }
  return inputs.map((_, i) => tokens.get(i + 1) ?? '');
}

describe('foldDiacritics', () => {
  it('folds every accented letter exactly as FTS5 does', () => {
    const inputs: string[] = [];
    for (let cp = 0x41; cp <= 0x2ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const letter = String.fromCodePoint(cp).normalize('NFC').toLowerCase();
      if (/\p{L}/u.test(letter) && /[̀-ͯ]/.test(letter.normalize('NFD'))) inputs.push(letter);
    }
    // Each combining mark after letters of several scripts. U+0345 is left out: FTS5 lowercases
    // it to iota, which is case folding, not accents.
    for (const base of ['a', 'x', 'ź', 'и', 'α', 'क', 'ا']) {
      for (let m = 0x300; m <= 0x36f; m++) if (m !== 0x345) inputs.push(`${base}${String.fromCodePoint(m)}k`.normalize('NFC'));
    }
    const tokens = fts5Tokens(inputs);
    const wrong = inputs.filter((s, i) => foldDiacritics(s) !== tokens[i]);
    expect(inputs.length).toBeGreaterThan(1500);
    expect(wrong).toEqual([]);
  });

  it('keeps Cyrillic and Greek letters that FTS5 keeps', () => {
    expect(foldDiacritics('мой')).toBe('мой');
    expect(foldDiacritics('всё')).toBe('всё');
    expect(foldDiacritics('άνθρωπος')).toBe('άνθρωπος');
    expect(foldDiacritics('café')).toBe('cafe');
    expect(foldDiacritics('café')).toBe('cafe');
    expect(foldDiacritics('и́')).toBe('и');
  });
});

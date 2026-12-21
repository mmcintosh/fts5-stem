// foldDiacritics must fold exactly as FTS5 does: the MATCH builder and analyzeQuery use it to drop
// words and stems that FTS5 would treat as the same token. Folding more than FTS5 would drop a word
// FTS5 keeps apart (the old version folded Cyrillic й to и). Checked against FTS5's own tokens.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { foldDiacritics, foldToken, tokenize, TOKENIZER } from '../src/index';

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

describe('foldToken', () => {
  it('folds every letter, number and mark exactly as FTS5 stores it', () => {
    // Each code point FTS5 keeps in a token, between two letters so it is never a token alone.
    const inputs: string[] = [];
    for (let cp = 0x41; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const ch = String.fromCodePoint(cp);
      if (/[\p{L}\p{N}\p{Co}\p{M}]/u.test(ch)) inputs.push(`q${ch}q`.normalize('NFC'));
    }
    const tokens = fts5Tokens(inputs);
    const wrong = inputs.filter((s, i) => foldToken(s) !== tokens[i]);
    expect(inputs.length).toBeGreaterThan(280000);
    expect(wrong.slice(0, 10)).toEqual([]);
  }, 120_000);

  it('splits text where FTS5 does, for every code point, whatever the runtime\'s Unicode version', () => {
    // Each code point between two letters: FTS5 makes one token of it, or two around it.
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE VIRTUAL TABLE t USING fts5(x, tokenize = "${TOKENIZER}")`);
    db.exec('CREATE VIRTUAL TABLE v USING fts5vocab(t, instance)');
    const insert = db.prepare('INSERT INTO t (rowid, x) VALUES (?, ?)');
    const inputs: string[] = [];
    db.exec('BEGIN');
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      inputs.push(`q${String.fromCodePoint(cp)}q`);
      insert.run(inputs.length, inputs.at(-1) as string);
    }
    db.exec('COMMIT');
    const counts = new Map<number, number>();
    for (const r of db.prepare('SELECT doc, count(*) AS n FROM v GROUP BY doc').iterate()) counts.set(Number(r.doc), Number(r.n));
    const wrong = inputs.filter((s, i) => tokenize(s).length !== counts.get(i + 1));
    expect(inputs.length).toBeGreaterThan(1_000_000);
    expect(wrong.slice(0, 10)).toEqual([]);
    // Emoji and currency signs newer than FTS5's tables stay inside a token, as FTS5 keeps them.
    expect(tokenize('great🤣 day, 20₽').map((t) => t.token)).toEqual(['great🤣', 'day', '20₽']);
  }, 300_000);

  it('folds a letter followed by a mark as FTS5 does, without joining them', () => {
    // Every Latin and Greek letter followed by each combining mark, in NFC: FTS5 folds code point
    // by code point, so a capital lowercased next to a mark must not be composed into another letter.
    const inputs: string[] = [];
    for (let cp = 0x41; cp <= 0x3ff; cp++) {
      const ch = String.fromCodePoint(cp);
      if (!/\p{L}/u.test(ch)) continue;
      for (let m = 0x300; m <= 0x36f; m++) inputs.push(`q${ch}${String.fromCodePoint(m)}q`.normalize('NFC'));
    }
    const tokens = fts5Tokens(inputs);
    expect(inputs.filter((s, i) => foldToken(s) !== tokens[i]).slice(0, 10)).toEqual([]);
    expect(foldToken('ΠΡΩΤΕΪ́ΝΗ')).toBe(fts5Tokens(['ΠΡΩΤΕΪ́ΝΗ'])[0]);
  });

  it('folds Greek final sigma, and leaves the capitals FTS5 leaves', () => {
    expect(foldToken('ΟΔΟΣ')).toBe('οδοσ');
    expect(foldToken('οδος')).toBe('οδοσ');
    expect(foldToken('µικρό')).toBe('μικρό');
    expect(foldToken('ᲡᲐᲥᲐᲠᲗᲕᲔᲚᲝ')).toBe('ᲡᲐᲥᲐᲠᲗᲕᲔᲚᲝ');
    expect(foldToken('Café')).toBe('cafe');
  });

  it('tokenize finds the tokens FTS5 finds, with their places', () => {
    const text = "L'été, ΟΔΟΣ e-mail café";
    expect(tokenize(text)).toEqual([
      { token: 'l', start: 0, end: 1 },
      { token: 'ete', start: 2, end: 5 },
      { token: 'οδοσ', start: 7, end: 11 },
      { token: 'e', start: 12, end: 13 },
      { token: 'mail', start: 14, end: 18 },
      { token: 'cafe', start: 19, end: 23 },
    ]);
    expect(tokenize(text).map((t) => t.token)).toEqual(fts5Tokens(text.split(/[^\p{L}]+/u)));
  });
});


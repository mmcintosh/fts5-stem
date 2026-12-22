// The FTS5 helpers against a real FTS5 table (node:sqlite): schema, indexing, the MATCH builder
// (including fuzzed input, which must never produce an FTS5 error), ranking and staleness.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { defineSearchTable, META_TABLE, type SearchTable, type SqlRunner, TOKENIZER } from '../src/index';
import { german } from '../src/languages/de';
import { english } from '../src/languages/en';
import { spanish } from '../src/languages/es';
import { french } from '../src/languages/fr';
import { hindi } from '../src/languages/hi';
import type { Language } from '../src/language';

const ROWS: [number, Language, string, string][] = [
  [1, spanish, 'Noches de verano', 'Las noches son largas y cálidas'],
  [2, german, 'Sommernächte', 'Die Nacht ist noch jung'],
  [3, hindi, 'किताबें', 'मैंने किताबें पढ़ीं'],
  [4, english, 'Running shoes', 'She runs every morning'],
  [5, french, "L'avion", "Les avions décollent à l'aube"],
  [6, english, 'Deform', 'The deform tool bends shapes'],
];

function open(table: SearchTable) {
  const db = new DatabaseSync(':memory:');
  for (const sql of table.createSql()) db.exec(sql);
  const insert = db.prepare(table.insertSql());
  for (const [id, lang, title, body] of ROWS) insert.run(...table.insertParams(id, lang, [title, body]));
  const { sql, params } = table.writeFingerprintSql();
  db.prepare(sql).run(...params);
  return db;
}
const search = (db: DatabaseSync, table: SearchTable, match: string | null) =>
  match === null
    ? []
    : db
        .prepare(`SELECT rowid FROM ${table.name} WHERE ${table.matchSql()} ORDER BY ${table.orderBySql({ weights: table.columns.includes('title') ? { title: 5 } : {} })}`)
        .all(match)
        .map((r) => Number(r.rowid));

describe('defineSearchTable', () => {
  const docs = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });
  const db = open(docs);

  it('creates a table with stem columns and the safe tokenizer', () => {
    expect(docs.stemColumns).toEqual(['title_stem', 'body_stem']);
    expect(docs.createSql()[1]).toContain(`tokenize = "${TOKENIZER}"`);
    expect(docs.insertSql()).toBe('INSERT OR REPLACE INTO docs_fts (rowid, title, body, title_stem, body_stem, lang) VALUES (?, ?, ?, ?, ?, ?)');
    expect(docs.deleteSql()).toBe('DELETE FROM docs_fts WHERE rowid = ?');
    expect(docs.createSql()[1]).toContain('lang UNINDEXED');
  });

  it('finds an accented word from a search typed without accents, through its stem', () => {
    const t = defineSearchTable({ name: 'accents_fts', columns: ['body'] });
    const adb = new DatabaseSync(':memory:');
    for (const sql of t.createSql()) adb.exec(sql);
    adb.prepare(t.insertSql()).run(...t.insertParams(1, spanish, ['Allí había una casa']));
    // "habian" is neither the word nor, folded, the stem of "había" (habi against hab): only the
    // accent-free stem indexed with it connects them.
    expect(search(adb, t, t.match('habian', spanish))).toEqual([1]);
    expect(search(adb, t, t.match('habían', spanish))).toEqual([1]);
  });

  it('finds inflected forms through stems, in the query language', () => {
    expect(search(db, docs, docs.match('noche', spanish))).toEqual([1]);
    expect(search(db, docs, docs.match('किताब', hindi))).toEqual([3]);
    expect(search(db, docs, docs.match('run', english))).toEqual([4]);
    expect(search(db, docs, docs.match('avion', french))).toEqual([5]);
  });

  it('keeps languages apart: a German query never matches Spanish stems', () => {
    // veranos stems to veran in both languages, but the Spanish row's stem is tagged esveran.
    expect(search(db, docs, docs.match('veranos', spanish))).toEqual([1]);
    expect(search(db, docs, docs.match('veranos', german))).toEqual([]);
  });

  it('never lets a tagged stem match an exact word ("deform" is not German "de" + "form")', () => {
    expect(search(db, docs, docs.match('form', german))).toEqual([]);
    expect(search(db, docs, docs.match('deform', english))).toEqual([6]);
  });

  it('matches exact words with no language, and several query languages at once', () => {
    expect(search(db, docs, docs.match('Nacht', null))).toEqual([2]);
    expect(search(db, docs, docs.match('veranos', [german, spanish]))).toEqual([1]);
  });

  it('requires every word by default, and any word in "any" mode', () => {
    expect(search(db, docs, docs.match('noches largas', spanish))).toEqual([1]);
    expect(search(db, docs, docs.match('noches morning', [spanish, english]))).toEqual([]);
    expect(search(db, docs, docs.match('noches morning', [spanish, english], { mode: 'any' })).sort()).toEqual([1, 4]);
  });

  it('ranks title matches above body matches with a title weight', () => {
    const two = new DatabaseSync(':memory:');
    for (const sql of docs.createSql()) two.exec(sql);
    const insert = two.prepare(docs.insertSql());
    insert.run(...docs.insertParams(1, spanish, ['Otro tema', 'Las noches de verano']));
    insert.run(...docs.insertParams(2, spanish, ['Las noches de verano', 'Otro tema']));
    expect(search(two, docs, docs.match('noches', spanish))).toEqual([2, 1]);
  });

  it('ranks an exact match above a stem-only match', () => {
    const two = new DatabaseSync(':memory:');
    for (const sql of docs.createSql()) two.exec(sql);
    const insert = two.prepare(docs.insertSql());
    insert.run(...docs.insertParams(1, spanish, ['Noches', 'texto']));
    insert.run(...docs.insertParams(2, spanish, ['Noche', 'texto']));
    expect(search(two, docs, docs.match('noche', spanish))).toEqual([2, 1]);
  });

  it('uses each word once, whatever its case or accents', () => {
    expect(docs.match('noche Noche NOCHE nóche', spanish)).toBe(docs.match('noche', spanish));
  });

  it('matches exact words whether the text or the query is composed (NFC) or decomposed (NFD)', () => {
    // FTS5 removes the breve from a decomposed й but keeps a composed one, so both sides go in as NFC.
    const two = new DatabaseSync(':memory:');
    for (const sql of docs.createSql()) two.exec(sql);
    const insert = two.prepare(docs.insertSql());
    insert.run(...docs.insertParams(1, null, ['мой дом'.normalize('NFD'), 'क़लम'.normalize('NFD')]));
    insert.run(...docs.insertParams(2, null, ['мой дом', 'क़लम']));
    for (const q of ['мой', 'мой'.normalize('NFD'), 'क़लम', 'क़लम'.normalize('NFD'), 'क़लम']) {
      expect(search(two, docs, docs.match(q, null)).sort(), q).toEqual([1, 2]);
    }
    expect(search(two, docs, docs.match('мои', null))).toEqual([]);
  });

  it('keeps words that FTS5 keeps apart, such as Cyrillic й and и', () => {
    expect(docs.match('мой мои', null)?.split(' AND ')).toHaveLength(2);
  });

  it('skips words without a letter or number, which some tokenizers drop entirely', () => {
    // Under the default tokenizer a lone combining mark is no token, so "x" AND "\u0301" would match nothing.
    const plain = defineSearchTable({ name: 'plain_fts', columns: ['title', 'body'], tokenizer: 'unicode61 remove_diacritics 2' });
    const pdb = open(plain);
    expect(search(pdb, plain, plain.match('noches \u0301', spanish))).toEqual([1]);
  });

  it('returns null for queries with no searchable words', () => {
    for (const q of ['', '   ', '?!', '"', '*', '()', null, undefined]) expect(docs.match(q, spanish)).toBeNull();
  });

  it('drops stop words unless every word is one', () => {
    const stop = new Set(['las', 'de']);
    expect(docs.match('las noches', spanish, { stopWords: stop })).toBe(docs.match('noches', spanish));
    expect(docs.match('de las', spanish, { stopWords: stop })).not.toBeNull();
  });

  it('caps the number of words and the input length', () => {
    const many = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
    expect(docs.match(many, null, { maxWords: 5 })?.split(' AND ')).toHaveLength(5);
    expect(docs.match(`${'x'.repeat(2000)} noche`, spanish)?.includes('noch')).toBe(false);
  });

  it('builds bm25 with a weight for every column', () => {
    expect(docs.rank()).toBe('bm25(docs_fts, 1, 1, 4, 4)');
    expect(docs.rank({ stemWeight: 1 })).toBe('bm25(docs_fts, 1, 1, 1, 1)');
    expect(docs.rank({ weights: { title: 5 }, stemWeight: 2 })).toBe('bm25(docs_fts, 5, 1, 10, 2)');
    expect(() => docs.rank({ stemWeight: -1 })).toThrow(RangeError);
    // @ts-expect-error titel isn't a column
    expect(() => docs.rank({ weights: { titel: 5 } })).toThrow(/isn't a column/);
    expect(docs.matchSql()).toBe('docs_fts MATCH ?');
    expect(() => docs.rank({ weights: { title: 1e308 }, stemWeight: 1e308 })).toThrow(RangeError);
    // From JavaScript, a string is not a list of columns.
    expect(() => defineSearchTable({ name: 'd', columns: 'body' as never })).toThrow(TypeError);
    expect(docs.orderBySql({ weights: { title: 5 } })).toBe('bm25(docs_fts, 5, 1, 20, 4) ASC');
  });
});

describe('the MATCH builder never produces an FTS5 error', () => {
  const docs = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });
  const db = open(docs);
  const run = (q: string) => search(db, docs, docs.match(q, [spanish, english, hindi], { mode: 'any' }));

  it('handles FTS5 syntax and hostile input', () => {
    const hostile = [
      '"', '""', '"hello', 'hello"', 'hello\u0000', '\u0000', 'a AND', 'OR b', 'NOT', 'NEAR(a b)', 'a NEAR/2 b',
      'title:noche', '{title}: noche', '- noche', '^noche', 'noche*', '(noche', 'noche)', "l'avion", "'''",
      'a + b', 'col:"x"', '" OR 1=1 --', 'नमस्ते"', 'é́', '́', '\uD800', '😀 noche', 'x'.repeat(5000),
    ];
    for (const q of hostile) expect(() => run(q), q).not.toThrow();
  });

  it('survives 3,000 random queries', () => {
    const alphabet = ['a', 'é', 'Ñ', 'ß', 'İ', 'क', '़', 'ि', 'த', '்', 'ك', 'ـ', 'ی', '‌', '­', '’', "'", '"', '*', '^', ':', '(', ')', '{', '}', '-', '+', '/', '\u0000', ' ', ' ', '  ', 'AND', 'OR', 'NOT', 'NEAR', '1', '😀', '\uD800', '\t'];
    let seed = 1;
    const rnd = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 3000; i++) {
      const q = Array.from({ length: 1 + Math.floor(rnd() * 12) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join('');
      expect(() => run(q), JSON.stringify(q)).not.toThrow();
    }
  });
});

describe('staleness', () => {
  it('tells stems that need rebuilding from a table that needs recreating', () => {
    const docs = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });
    const stored = JSON.parse(docs.fingerprint);
    const variant = (change: Record<string, unknown>) => JSON.stringify({ ...stored, ...change });
    expect(docs.status(docs.fingerprint)).toBe('current');
    expect(docs.status(null)).toBe('stems');
    expect(docs.status(variant({ analyzer: 'fts5-snowball-1+snowball-3.0.0' }))).toBe('stems');
    expect(docs.status(variant({ tag: false }))).toBe('stems');
    expect(docs.status(variant({ tokenizer: 'unicode61' }))).toBe('table');
    expect(docs.status(variant({ columns: ['title'] }))).toBe('table');
    expect(docs.status(variant({ languageColumn: 'language' }))).toBe('table');
    expect(docs.status('not json')).toBe('table');
    expect(docs.isStale(variant({ tag: false }))).toBe(true);
  });

  it('reports a missing or different fingerprint as stale, and the recorded one as current', () => {
    const docs = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });
    const db = open(docs);
    const read = (t: SearchTable) => {
      const { sql, params } = t.readFingerprintSql();
      return (db.prepare(sql).get(...params) as { value: string } | undefined)?.value;
    };
    expect(docs.isStale(read(docs))).toBe(false);
    expect(docs.isStale(undefined)).toBe(true);
    const untagged = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'], tag: false });
    expect(untagged.isStale(read(untagged))).toBe(true);
    const other = defineSearchTable({ name: 'other_fts', columns: ['title'] });
    expect(other.isStale(read(other))).toBe(true);
  });
});

describe('validation', () => {
  it('rejects names that are not plain identifiers', () => {
    expect(() => defineSearchTable({ name: 'docs; DROP TABLE x', columns: ['a'] })).toThrow(RangeError);
    expect(() => defineSearchTable({ name: 'docs', columns: ['a b'] })).toThrow(RangeError);
    expect(() => defineSearchTable({ name: 'docs', columns: [] })).toThrow(RangeError);
    expect(() => defineSearchTable({ name: 'docs', columns: ['a', 'a_stem'] })).toThrow(RangeError);
    expect(() => defineSearchTable({ name: 'docs', columns: ['lang'] })).toThrow(RangeError);
    expect(() => defineSearchTable({ name: 'docs', columns: ['Title', 'title'] })).toThrow(RangeError);
    expect(() => defineSearchTable({ name: 'docs', columns: ['a'], languageColumn: 'x y' })).toThrow(RangeError);
  });

  it('requires one value per column', () => {
    const docs = defineSearchTable({ name: 'docs', columns: ['title', 'body'] });
    expect(() => docs.stemValues(spanish, ['only one'])).toThrow(RangeError);
  });
});

describe('rebuildStems', () => {
  const docs = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });
  const languages = [spanish, german, hindi, english, french];
  const runnerFor = (db: DatabaseSync, withBatch: boolean): SqlRunner => ({
    all: (sql, params) => db.prepare(sql).all(...params),
    run: (sql, params) => db.prepare(sql).run(...params),
    ...(withBatch && {
      batch: (list) => {
        db.exec('BEGIN');
        for (const { sql, params } of list) db.prepare(sql).run(...params);
        db.exec('COMMIT');
      },
    }),
  });
  const stems = (db: DatabaseSync) => db.prepare('SELECT rowid, title_stem, body_stem FROM docs_fts ORDER BY rowid').all();

  for (const withBatch of [true, false]) {
    it(`restores every row's stems from its text and languages (${withBatch ? 'batch' : 'run'})`, async () => {
      const db = open(docs);
      const insert = db.prepare(docs.insertSql());
      insert.run(...docs.insertParams(-5, null, ['Ohne Sprache', 'nur exakt']));
      insert.run(...docs.insertParams(40, [spanish, english], ['Noches and nights', 'running']));
      const expected = stems(db);
      db.exec("UPDATE docs_fts SET title_stem = '', body_stem = ''");
      db.prepare(`UPDATE ${META_TABLE} SET value = ?`).run(JSON.stringify({ ...JSON.parse(docs.fingerprint), analyzer: 'old' }));
      expect(search(db, docs, docs.match('noche', spanish))).toEqual([]);
      const read = () => (db.prepare(docs.readFingerprintSql().sql).get(...docs.readFingerprintSql().params) as { value: string }).value;
      expect(docs.status(read())).toBe('stems');

      expect(await docs.rebuildStems(runnerFor(db, withBatch), { languages, batchSize: 3 })).toEqual({ rows: 8, more: false });
      expect(stems(db)).toEqual(expected);
      expect(docs.status(read())).toBe('current');
      expect(search(db, docs, docs.match('noche', spanish)).sort()).toEqual([1, 40]);
      expect(search(db, docs, docs.match('nights', english))).toEqual([40]);
    });
  }

  it('records the fingerprint of an empty table', async () => {
    const db = new DatabaseSync(':memory:');
    for (const sql of docs.createSql()) db.exec(sql);
    expect(await docs.rebuildStems(runnerFor(db, true), { languages })).toEqual({ rows: 0, more: false });
    expect(docs.status((db.prepare(docs.readFingerprintSql().sql).get(docs.name) as { value: string }).value)).toBe('current');
  });

  it('refuses a row in a language it was not given', async () => {
    const db = open(docs);
    await expect(docs.rebuildStems(runnerFor(db, true), { languages: [spanish] })).rejects.toThrow(/"de"/);
    await expect(docs.rebuildStems(runnerFor(db, true), { languages, batchSize: 0 })).rejects.toThrow(RangeError);
    await expect(docs.rebuildStems(runnerFor(db, true), { languages, maxRows: 0 })).rejects.toThrow(RangeError);
  });

  it('never matches the language column', () => {
    const db = open(docs);
    expect(search(db, docs, docs.match('es', null))).toEqual([]);
    expect(search(db, docs, docs.match('hi', null))).toEqual([]);
  });
});

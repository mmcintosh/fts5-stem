import { DatabaseSync } from 'node:sqlite';
import { beforeAll, describe, expect, it } from 'vitest';
import { defineSearchTable, defineWordList, type MatchOptions, sqliteRunner } from '../src/index';
import { arabic } from '../src/languages/ar';
import { english } from '../src/languages/en';
import { french } from '../src/languages/fr';
import { german } from '../src/languages/de';
import { greek } from '../src/languages/el';
import { hindi } from '../src/languages/hi';
import { hungarian } from '../src/languages/hu';
import { spanish } from '../src/languages/es';
import type { Language } from '../src/language';
import { englishStopWords } from '../src/stopwords';
import { editDistance } from '../src/words';

const docs = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });
const words = defineWordList(docs);
const ROWS: [Language, string, string][] = [
  [english, 'The museum', 'Opening hours of the national museum in Madrid'],
  [english, 'Accommodation', 'Accommodation near the station, and bicycle hire'],
  [spanish, 'La canción', 'Una canción sobre el corazón de Madrid'],
  [german, 'Straßenfest', 'Viele Häuser in der Straße'],
  [french, "L'avion", "Un voyage en avion, l'aéroport est loin"],
  [hindi, 'किताबें', 'मैंने किताबें पढ़ीं और विश्वविद्यालय देखा'],
  [arabic, 'المكتبة', 'المكتبة الوطنية في المدينة'],
];

const open = () => {
  const db = new DatabaseSync(':memory:');
  for (const sql of [...docs.createSql(), ...words.createSql()]) db.exec(sql);
  for (const [i, [language, ...values]] of ROWS.entries()) {
    db.prepare(docs.insertSql()).run(...docs.insertParams(i + 1, language, values));
  }
  return db;
};
const db = open();
const runner = sqliteRunner(db);
beforeAll(() => words.refresh(runner));
const correct = (q: string, l: Language | Language[] = english, options = {}) => words.correct(runner, q, l, options);
const titles = (q: string, l: Language) => {
  const m = docs.match(q, l);
  return m ? db.prepare('SELECT title FROM docs_fts WHERE docs_fts MATCH ?').all(m).map((r) => r.title) : [];
};

describe('editDistance', () => {
  it('counts a letter added, left out or changed, and a swap of neighbours, as one', () => {
    for (const [a, b, n] of [['museum', 'museum', 0], ['musem', 'museum', 1], ['musseum', 'museum', 1], ['muzeum', 'museum', 1], ['musuem', 'museum', 1], ['', 'abc', 3], ['madird', 'madrid', 1], ['kitten', 'sitting', 3]] as const) {
      expect(editDistance([...a], [...b]), `${a} ${b}`).toBe(n);
      expect(editDistance([...b], [...a]), `${b} ${a}`).toBe(n);
    }
  });
});

describe('correct', () => {
  it('finds the closest word, and match() then finds the row', async () => {
    expect(await correct('musem')).toEqual({ query: 'museum', corrections: [{ word: 'musem', suggestion: 'museum' }] });
    expect(titles('musem', english)).toEqual([]);
    expect(titles((await correct('musem')).query, english)).toEqual(['The museum']);
  });
  it("doesn't suggest a word with the unspaced text it touches", async () => {
    const own = new DatabaseSync(':memory:');
    const list = defineWordList(docs);
    for (const sql of [...docs.createSql(), ...list.createSql()]) own.exec(sql);
    for (let i = 1; i <= 120; i++) own.prepare(docs.insertSql()).run(...docs.insertParams(i, english, ['x', 'microsoft的 產品']));
    await list.refresh(sqliteRunner(own));
    expect((await list.correct(sqliteRunner(own), 'microsft', english)).corrections).toEqual([]);
  });
  it('keeps the rest of the query as typed', async () => {
    const r = await correct('  The Musem, "opening hours"  -lisbon (madird)');
    expect(r.query).toBe('  The museum, "opening hours"  -lisbon (madrid)');
    expect(titles(r.query, english)).toEqual(['The museum']);
  });
  it('corrects a word inside an OR', async () => {
    const r = await correct('lisbon OR madird');
    expect(r.query).toBe('lisbon OR madrid');
    expect(titles(r.query, english)).toContain('The museum');
  });
  it('corrects two edits in a long word, one in a short one', async () => {
    expect((await correct('acomodation')).query).toBe('accommodation');
    expect((await correct('mdrd')).corrections).toEqual([]);
  });
  it('leaves a query alone when every word is in the table, or nothing is close', async () => {
    for (const q of ['museum hours', 'MUSEUM', 'zzzzzzzz', 'x1234y', '1999', 'the', 'teh', '', '   ', 'OR', '-musem', '"musem"', '"musem hours']) {
      expect(await correct(q), q).toEqual({ query: q, corrections: [] });
    }
    for (const q of [null, undefined]) expect(await words.correct(runner, q, english)).toEqual({ query: '', corrections: [] });
  });
  it("leaves another form of a word alone, since its stem finds it", async () => {
    expect((await correct('bicycles')).corrections).toEqual([]);
    expect(titles('bicycles', english)).toEqual(['Accommodation']);
    // With no languages there are no stems, so the word finds nothing as typed.
    expect((await correct('bicycles', [])).query).toBe('bicycle');
  });
  it('gives suggestions with the accents the rows have', async () => {
    expect((await correct('cancoin', spanish)).query).toBe('canción');
    expect((await correct('corazzon', spanish)).query).toBe('corazón');
    expect((await correct('Haüzer', german)).query).toBe('häuser');
  });
  it('corrects the part after an apostrophe', async () => {
    const r = await correct("l'aeropprt", french);
    expect(r).toEqual({ query: "l'aéroport", corrections: [{ word: "l'aeropprt", suggestion: "l'aéroport" }] });
    expect(titles(r.query, french)).toEqual(["L'avion"]);
  });
  it('corrects Hindi and Arabic', async () => {
    expect((await correct('विश्वविद्यलय', hindi)).query).toBe('विश्वविद्यालय');
    expect((await correct('الوطنبة', arabic)).query).toBe('الوطنية');
  });
  it('leaves the word being typed, with prefix', async () => {
    expect((await correct('musem', english, { prefix: true })).corrections).toEqual([]);
    expect((await correct('musem ', english, { prefix: true })).query).toBe('museum ');
    expect((await correct('musem madird', english, { prefix: true })).query).toBe('museum madird');
  });
  it('leaves a query longer than maxLength alone', async () => {
    expect((await correct('madird musem', english, { maxLength: 11 })).query).toBe('madird musem');
    expect((await correct('madird musem', english, { maxLength: 12 })).query).toBe('madrid musem');
  });
  it("works the same with syntax: 'words'", async () => {
    expect((await correct('-musem hours', english, { syntax: 'words' })).query).toBe('-museum hours');
  });
  it('corrects each repeat of a word, and lists it once', async () => {
    expect(await correct('musem musem')).toEqual({ query: 'museum museum', corrections: [{ word: 'musem', suggestion: 'museum' }] });
  });
  it('corrects up to maxCorrections words, from the start', async () => {
    const q = 'musem madird statoin acommodation natoinal openign';
    expect((await correct(q)).query).toBe('museum madrid station acommodation natoinal openign');
    expect((await correct(q, english, { maxCorrections: 6 })).query).toBe('museum madrid station accommodation national opening');
    expect((await correct(q, english, { maxCorrections: 0 })).query).toBe(q);
    await expect(correct(q, english, { maxCorrections: -1 })).rejects.toThrow(RangeError);
  });
  it('never fails on odd input, nor joins more than five SELECTs', async () => {
    const strict = { ...runner, all: (sql: string, params: Parameters<typeof runner.all>[1]) => {
      expect(sql.split('UNION ALL').length).toBeLessThanOrEqual(5);
      expect(params.length).toBeLessThanOrEqual(100);
      return runner.all(sql, params);
    } };
    const odd = ['musem" OR *', "mus'em''", 'NEAR(musem)', '{body}: musem', 'musem^2 + "', '\u0000musem\u0000', '💥musem💥', 'mu­sem', `${'musemx '.repeat(400)}`, Array.from({ length: 60 }, (_, i) => `qwert${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + (i >> 3))}`).join(' ')];
    for (const q of odd) {
      const r = await words.correct(strict, q, english, { maxCorrections: 20 });
      const m = docs.match(r.query, english);
      if (m) db.prepare('SELECT 1 FROM docs_fts WHERE docs_fts MATCH ?').all(m);
    }
    await expect(words.correct(runner, 3 as never, english)).rejects.toThrow(TypeError);
  });
});

/** A table of one-column rows, and its filled word list. */
const tableOf = async (rows: [string, Language | null][], name = 'body', options = {}) => {
  const t = defineSearchTable({ name: 't', columns: [name] });
  const list = defineWordList(t, options);
  const d = new DatabaseSync(':memory:');
  for (const sql of [...t.createSql(), ...list.createSql()]) d.exec(sql);
  for (const [i, [text, l]] of rows.entries()) d.prepare(t.insertSql()).run(...t.insertParams(i + 1, l, [text]));
  const run = sqliteRunner(d);
  await list.refresh(run);
  const find = (q: string, l: Language, o: MatchOptions = {}) => {
    const m = t.match(q, l, o);
    return m ? d.prepare('SELECT rowid AS id FROM t WHERE t MATCH ? ORDER BY rowid').all(m).map((r) => r.id) : [];
  };
  return { t, d, run, find, fix: async (q: string, l: Language | null, o = {}) => (await list.correct(run, q, l, o)).query };
};

describe('a typo that the table has too', () => {
  const rows = (common: number, rare: number): [string, Language][] => [
    ...Array.from({ length: common }, (): [string, Language] => ['personas', spanish]),
    ...Array.from({ length: rare }, (): [string, Language] => ['porsona', spanish]),
  ];
  it('is corrected when the right word is in 100 times as many rows', async () => {
    expect(await (await tableOf(rows(100, 1))).fix('porsonas', spanish)).toBe('personas');
    expect(await (await tableOf(rows(99, 1))).fix('porsonas', spanish)).toBe('porsonas');
    expect(await (await tableOf(rows(900, 9))).fix('porsonas', spanish)).toBe('personas');
  });
  it('is left alone when it is in 10 rows or more', async () => {
    expect(await (await tableOf(rows(1500, 10))).fix('porsonas', spanish)).toBe('porsonas');
  });
  it('comes after words found nowhere, within maxCorrections', async () => {
    const { fix } = await tableOf([...rows(100, 1), ['museo', spanish]]);
    expect(await fix('porsonas musoe', spanish, { maxCorrections: 1 })).toBe('porsonas museo');
    expect(await fix('porsonas musoe', spanish)).toBe('personas museo');
  });
});

describe('what correct() must not do', () => {
  it('change a word that match() finds through its stem', async () => {
    const { fix } = await tableOf([['cunning fox', english], ['He runs every day', english]]);
    expect(await fix('running', english)).toBe('running');
    expect(await fix('running', english, { syntax: 'words' })).toBe('running');
    expect(await fix('runnning', english)).toBe('cunning');
  });
  it('leave a word whose stem finds nothing: in another language, or with other accents', async () => {
    const { fix } = await tableOf([['bicycle', spanish], ['a telephone', null], ['korok', hungarian]]);
    expect(await fix('bicycles', english)).toBe('bicycle');
    expect(await fix('telephones', english)).toBe('telephone');
    expect(await fix('köröm', hungarian)).toBe('korok');
  });
  it('correct stop words, when given them', async () => {
    const { fix, find } = await tableOf([['wheat in the museum', english], ['a museum', english]]);
    const stopWords = englishStopWords;
    expect(await fix('what musem', english, { stopWords })).toBe('what museum');
    expect(find(await fix('what musem', english, { stopWords }), english, { stopWords })).toEqual([1, 2]);
  });
  it('push an exclusion out of reach of maxWords or maxLength', async () => {
    const { fix, find } = await tableOf([['museum station in Lisbon', english], ['museum station', english]]);
    expect(find(await fix('musem station -lisbon', english, { maxWords: 3 }), english, { maxWords: 3 })).toEqual([2]);
    const tight = { maxLength: 21 };
    expect(await fix('musem station -lisbon', english, tight)).toBe('musem station -lisbon');
    expect(await fix('musemu station -lisbon', english, { maxLength: 22 })).toBe('museum station -lisbon');
  });
  it('make non-words of contractions', async () => {
    const { fix } = await tableOf([['would are has could were have', english]]);
    for (const q of ["wouldn't", "aren't", "hasn’t", "couldn't", "weren't", "haven't"]) expect(await fix(q, english)).toBe(q);
  });
  it('cut a word at a soft hyphen', async () => {
    const { fix } = await tableOf([['accommodation', english], ['a nation', english]]);
    for (const q of ['accommo\u00addation', 'acommo\u00addation']) expect(await fix(q, english)).toBe(q);
  });
  it('suggest a word that is gone from the table', async () => {
    const { d, fix } = await tableOf([['una canción', spanish], ['otra', spanish]]);
    expect(await fix('cancoin', spanish)).toBe('canción');
    d.exec('DELETE FROM t WHERE rowid = 1');
    expect(await fix('cancoin', spanish)).toBe('cancoin');
  });
  it('take one Chinese name for another', async () => {
    const { fix } = await tableOf([['南京大学', null]]);
    expect(await fix('北京大学', null)).toBe('北京大学');
  });
});

describe('other scripts and tables', () => {
  it('corrects Greek words that end in a final sigma, and writes it', async () => {
    const { fix } = await tableOf([['ο κόσμος και ο δρόμος', greek]]);
    expect(await fix('δρόος', greek)).toBe('δρόμος');
    expect(await fix('κόσμς', greek)).toBe('κόσμος');
  });
  it('keeps accents whatever the column is called', async () => {
    for (const name of ['i', 'w', 'r', 'word']) expect(await (await tableOf([['una canción', spanish]], name)).fix('cancoin', spanish)).toBe('canción');
  });
});

describe('the list', () => {
  it('holds the words of the text columns, not stems, numbers or languages', () => {
    const list = db.prepare('SELECT word, row_count AS n FROM docs_fts_words').all().map((r) => `${r.word} ${r.n}`);
    expect(list).toContain('madrid 2');
    expect(list).toContain('cancion 1');
    expect(list.filter((w) => /^(en|es|de)(museum|cancion|strass)/.test(w))).toEqual([]);
  });
  it('follows the table at refresh(), with minRows', async () => {
    const db2 = open();
    const list = defineWordList(docs, { name: 'w2', minRows: 2 });
    const run2 = sqliteRunner(db2);
    for (const sql of [...list.createSql(), ...list.createSql()]) db2.exec(sql);
    await list.refresh(run2);
    const all = () => db2.prepare('SELECT word FROM w2 ORDER BY word').all().map((r) => r.word);
    expect(all()).toEqual(['madrid', 'the']);
    db2.prepare('DELETE FROM docs_fts WHERE rowid = 3').run();
    await list.refresh({ all: run2.all, run: run2.run });
    expect(all()).toEqual(['the']);
    expect((await list.correct(run2, 'madird', english)).corrections).toEqual([]);
    for (const sql of list.dropSql()) db2.exec(sql);
    expect(db2.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'w2%'").all()).toEqual([]);
  });
  describe('in steps, on a table with more words than one step reads', { timeout: 60_000 }, () => {
    // Made-up words, in two scripts so that they sort far apart: 40 to a row.
    const word = (n: number) => [...Array(5)].map((_, i) => String.fromCodePoint((n % 3 ? 97 : 0x3b1) + (Math.floor(n / 16 ** i) % 16))).join('');
    const text = (row: number) => Array.from({ length: 40 }, (_, i) => word(row * 37 + i * (1 + (row % 5)) * 211)).join(' ');
    const big = () => {
      const d = new DatabaseSync(':memory:');
      for (const sql of [...docs.createSql(), ...words.createSql()]) d.exec(sql);
      const insert = d.prepare(docs.insertSql());
      d.exec('BEGIN');
      for (let i = 1; i <= 1200; i++) insert.run(...docs.insertParams(i, i % 2 ? spanish : english, [text(i).slice(0, 23), text(i)]));
      d.exec('COMMIT');
      return d;
    };
    /** Rows 100 to 600 change, so some words go, some are new and some become rarer. */
    const change = (d: DatabaseSync) => {
      d.exec('DELETE FROM docs_fts WHERE rowid BETWEEN 100 AND 600');
      const insert = d.prepare(docs.insertSql());
      for (let i = 5000; i < 5300; i++) insert.run(...docs.insertParams(i, spanish, ['', text(i * 31)]));
    };
    const listOf = (d: DatabaseSync) => d.prepare('SELECT word, row_count AS n FROM docs_fts_words ORDER BY word').all().map((r) => `${r.word} ${r.n}`);
    /** The list made in one statement, to compare. */
    const expected = (d: DatabaseSync) =>
      d.prepare("SELECT term, max(doc) AS n FROM docs_fts_words_vocab WHERE col IN ('title', 'body') AND length(term) >= 3 GROUP BY term ORDER BY term").all().map((r) => `${r.term} ${r.n}`);
    /** Each word is in the trigram index once, and no other is. */
    const checkIndex = (d: DatabaseSync) => {
      const ids = (sql: string) => d.prepare(sql).all().map((r) => r.id).join();
      expect(ids('SELECT rowid AS id FROM docs_fts_words_fts ORDER BY rowid')).toBe(ids('SELECT id FROM docs_fts_words ORDER BY id'));
      const first = (w: string) => `"${[...` ${w}`].slice(0, 3).join('')}"`;
      for (const w of d.prepare('SELECT id, word FROM docs_fts_words WHERE id % 2003 = 0').all()) {
        const found = d.prepare('SELECT rowid AS id FROM docs_fts_words_fts WHERE docs_fts_words_fts MATCH ?').all(first(String(w.word))).map((r) => r.id);
        const want = d.prepare("SELECT id FROM docs_fts_words WHERE word LIKE substr(?, 1, 2) || '%' ORDER BY id").all(String(w.word)).map((r) => r.id);
        expect(found).toEqual(want);
      }
      d.exec("INSERT INTO docs_fts_words_fts (docs_fts_words_fts) VALUES ('integrity-check')");
    };
    const changes = (d: DatabaseSync) => Number(d.prepare('SELECT total_changes() AS n').get()?.n);

    it('makes the same list as one statement would, and again after changes', async () => {
      const d = big();
      const run = sqliteRunner(d);
      let reads = 0;
      const counted = { ...run, all: (...args: Parameters<typeof run.all>) => {
        reads++;
        return run.all(...args);
      } };
      await words.refresh(counted);
      expect(reads).toBeGreaterThan(2);
      expect(listOf(d)).toEqual(expected(d));
      checkIndex(d);
      change(d);
      await words.refresh(run);
      expect(listOf(d)).toEqual(expected(d));
      checkIndex(d);
    });
    it('writes nothing when nothing changed', async () => {
      const d = big();
      await words.refresh(sqliteRunner(d));
      const before = changes(d);
      await words.refresh(sqliteRunner(d));
      expect(changes(d)).toBe(before);
    });
    it('can fail part way, and be run again', async () => {
      const d = big();
      const run = sqliteRunner(d);
      await words.refresh(run);
      change(d);
      let batches = 0;
      const failing = {
        ...run,
        batch: (list: Parameters<NonNullable<typeof run.batch>>[0]) => {
          if (++batches === 2) throw new Error('overloaded');
          return run.batch?.(list);
        },
      };
      await expect(words.refresh(failing)).rejects.toThrow('overloaded');
      checkIndex(d);
      await words.refresh(run);
      expect(listOf(d)).toEqual(expected(d));
      checkIndex(d);
    });
    it('works without transactions, after failing at any statement', async () => {
      const d = big();
      const { all, run } = sqliteRunner(d);
      await words.refresh({ all, run });
      for (const stop of [1, 2, 3, 5, 6]) {
        d.exec(`DELETE FROM docs_fts WHERE rowid BETWEEN ${stop * 150} AND ${stop * 150 + 100}`);
        let n = 0;
        const failing = { all, run: (...args: Parameters<typeof run>) => {
          if (++n === stop) throw new Error('lost');
          return run(...args);
        } };
        await expect(words.refresh(failing)).rejects.toThrow('lost');
      }
      await words.refresh({ all, run });
      expect(listOf(d)).toEqual(expected(d));
      checkIndex(d);
    });
    it('empties the list when the table is emptied', async () => {
      const d = big();
      await words.refresh(sqliteRunner(d));
      d.exec('DELETE FROM docs_fts');
      await words.refresh(sqliteRunner(d));
      expect(listOf(d)).toEqual([]);
      checkIndex(d);
    });
  });
  it("never empties a table that isn't its own", async () => {
    const d = new DatabaseSync(':memory:');
    const list = defineWordList(docs, { name: 'terms' });
    d.exec("CREATE TABLE terms (id INTEGER PRIMARY KEY, word TEXT); INSERT INTO terms (word) VALUES ('mine')");
    for (const sql of [...docs.createSql(), ...list.createSql()]) d.exec(sql);
    const { all, run } = sqliteRunner(d);
    await expect(list.refresh({ all, run })).rejects.toThrow(/row_count/);
    await expect(list.refresh(sqliteRunner(d))).rejects.toThrow(/row_count/);
    expect(d.prepare('SELECT word FROM terms').all()).toHaveLength(1);
  });
  it('checks its options', () => {
    expect(() => defineWordList(docs, { name: 'a b' })).toThrow(RangeError);
    for (const name of ['DOCS_fts', 'docs', 'docs_fts_data', 'fts5_stem_meta']) expect(() => defineWordList(docs, { name }), name).toThrow(RangeError);
    for (const minRows of [0, 1.5, Number.NaN]) expect(() => defineWordList(docs, { minRows })).toThrow(RangeError);
  });
});

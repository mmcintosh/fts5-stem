// The PostgreSQL table: its SQL, its limits, rebuilding, ranking, and, fuzzed against an FTS5 table
// with the same rows, that every query finds the same rows in both. On PGlite (PostgreSQL in
// WebAssembly), or on the server POSTGRES_URL names (as CI does, with PostgreSQL in Docker).
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defineSearchTable, defineSynonyms, type MatchOptions, type SqlRunner } from '../src/index';
import type { Language } from '../src/language';
import { arabic } from '../src/languages/ar';
import { german } from '../src/languages/de';
import { greek } from '../src/languages/el';
import { spanish } from '../src/languages/es';
import { french } from '../src/languages/fr';
import { hindi } from '../src/languages/hi';
import { japanese } from '../src/languages/ja';
import { georgian } from '../src/languages/ka';
import { russian } from '../src/languages/ru';
import { thai } from '../src/languages/th';
import { turkish } from '../src/languages/tr';
import { chinese } from '../src/languages/zh';
import { definePostgresTable, type PostgresClientLike, postgresRunner } from '../src/postgres';
import { spanishStopWords } from '../src/stopwords';

let client: PostgresClientLike & { close(): Promise<void> };
beforeAll(async () => {
  const url = process.env.POSTGRES_URL;
  if (url) {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    client = { query: (sql, params) => c.query(sql, params), close: () => c.end() };
  } else {
    const db = new PGlite();
    client = { query: (sql, params) => db.query(sql, params), close: () => db.close() };
  }
}, 60_000);
afterAll(() => client?.close());

/** A fresh table: dropped first, so a server keeps nothing from a run before. */
const fresh = async (table: { createSql(): string[]; dropSql(): string[] }) => {
  for (const sql of table.dropSql()) await client.query(sql);
  for (const sql of table.createSql()) await client.query(sql);
};
const ids = async (table: string, column: string, query: string | null) =>
  query ? (await client.query(`SELECT id FROM ${table} WHERE ${column} @@ $1::tsquery`, [query])).rows.map((r) => Number(r.id)).sort((a, b) => a - b) : [];

describe('definePostgresTable', { timeout: 60_000 }, () => {
  const docs = definePostgresTable({ name: 'docs_search', columns: ['title', 'body'] });

  it('gives the SQL to create the table and its index', () => {
    expect(docs.createSql()).toEqual([
      'CREATE TABLE IF NOT EXISTS fts5_stem_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS docs_search (id bigint PRIMARY KEY, title TEXT, body TEXT, lang TEXT, search TSVECTOR NOT NULL)',
      'CREATE INDEX IF NOT EXISTS docs_search_search_idx ON docs_search USING GIN (search)',
    ]);
    expect(docs.insertSql()).toBe(
      'INSERT INTO docs_search (id, title, body, lang, search) VALUES ($1, $2, $3, $4, $5::tsvector) ' +
        'ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, lang = EXCLUDED.lang, search = EXCLUDED.search',
    );
  });

  it('refuses bad names and types', () => {
    expect(() => definePostgresTable({ name: 'a b', columns: ['x'] })).toThrow(RangeError);
    expect(() => definePostgresTable({ name: 't', columns: [] })).toThrow(RangeError);
    expect(() => definePostgresTable({ name: 't', columns: ['x', 'X'] })).toThrow(RangeError);
    expect(() => definePostgresTable({ name: 't', columns: ['search'] })).toThrow(RangeError);
    expect(() => definePostgresTable({ name: 't', columns: ['x'], idType: 'int; DROP TABLE t' })).toThrow(RangeError);
    expect(definePostgresTable({ name: 't', columns: ['x'], idType: 'varchar(64)' }).createSql()[1]).toContain('id varchar(64) PRIMARY KEY');
  });

  it('writes words as FTS5 folds them, and tagged stems, each column apart', () => {
    expect(docs.searchVector(spanish, ['Noches', "Café l'été"])).toBe("'noches':1A 'cafe':3B 'l':4B 'ete':5B 'esnoch':7C 'escaf':9D 'eslet':10D");
  });

  it('quotes everything typed: no input is read as tsquery syntax', () => {
    expect(docs.match("it's a \\ & | ! <-> :* (x)", spanish)).toBe(
      "(('it':AB <-> 's':AB) | 'esits':CD) & ('a':AB | 'esa':CD) & ('x':AB | 'esx':CD)",
    );
    expect(docs.match('', spanish)).toBeNull();
    expect(docs.match('-solo', spanish)).toBeNull();
  });

  it('ranks with ts_rank, the weights scaled to 0 to 1', () => {
    expect(docs.rank()).toBe("ts_rank('{1,1,0.25,0.25}', search, $1::tsquery, 0)");
    expect(docs.rank({ queryParam: '$3', weights: { title: 2 }, stemWeight: 1, normalization: 1 })).toBe(
      "ts_rank('{0.5,1,0.5,1}', search, $3::tsquery, 1)",
    );
    expect(() => docs.rank({ queryParam: '1; DROP TABLE x' })).toThrow(RangeError);
    expect(() => docs.rank({ weights: { title: -1 } })).toThrow(RangeError);
    // @ts-expect-error titel isn't a column
    expect(() => docs.rank({ weights: { titel: 5 } })).toThrow(/isn't a column/);
    expect(docs.matchSql()).toBe('search @@ $1::tsquery');
    // The names up to 0.1.0-alpha.7 throw from JavaScript, rather than fall back to the defaults.
    expect(() => docs.rank({ query: '$2' } as never)).toThrow(/queryParam/);
    expect(() => definePostgresTable({ name: 't', columns: ['a'], vectorColumn: 'tsv' } as never)).toThrow(/searchColumn/);
    expect(definePostgresTable({ name: 't', columns: ['constructor', 'b'] }).rank()).toContain('ts_rank(');
    expect(docs.matchSql({ queryParam: '$2' })).toBe('search @@ $2::tsquery');
    expect(() => docs.matchSql({ queryParam: '1 OR true' })).toThrow(RangeError);
    expect(docs.orderBySql({ weights: { title: 2 } })).toBe(`${docs.rank({ weights: { title: 2 } })} DESC`);
    expect(() => definePostgresTable({ name: 't', columns: ['a', 'b', 'c'] }).rank({ weights: { b: 2 } })).toThrow(/together/);
  });

  it('finds rows, replaces a row inserted again, and ranks an exact title first', async () => {
    await fresh(docs);
    const rows: [number, string, string][] = [
      [1, 'Las noches de verano', 'Calor y playa'],
      [2, 'Invierno', 'Una noche fría'],
      [3, 'Playa', 'Arena'],
    ];
    for (const [id, title, body] of rows) await client.query(docs.insertSql(), docs.insertParams(id, spanish, [title, body]));
    expect(await ids('docs_search', 'search', docs.match('noche', spanish))).toEqual([1, 2]);
    expect(await ids('docs_search', 'search', docs.match('"noches de verano"', spanish))).toEqual([1]);
    expect(await ids('docs_search', 'search', docs.match('verano playa', spanish))).toEqual([1]);
    expect(await ids('docs_search', 'search', docs.match('verano playa', spanish, { mode: 'any' }))).toEqual([1, 3]);
    // No phrase runs from the title into the body.
    expect(await ids('docs_search', 'search', docs.match('"verano calor"', spanish))).toEqual([]);
    await client.query(docs.insertSql(), docs.insertParams(3, spanish, ['Montaña', 'Nieve\u0000']));
    expect(await ids('docs_search', 'search', docs.match('playa', spanish))).toEqual([1]);
    const ranked = await client.query(
      `SELECT id FROM docs_search WHERE search @@ $1::tsquery ORDER BY ${docs.rank({ weights: { title: 5 } })} DESC`,
      [docs.match('playa OR arena OR invierno', spanish)],
    );
    expect(ranked.rows.map((r) => Number(r.id))).toEqual([2, 1]);
    await client.query(docs.deleteSql(), [2]);
    expect(await ids('docs_search', 'search', docs.match('noche', spanish))).toEqual([1]);
  });

  it('takes rows past PostgreSQL limits without an error, and still finds their words', async () => {
    await fresh(docs);
    const long = `${Array.from({ length: 20000 }, (_, i) => `palabra${i}`).join(' ')} final`;
    const repeated = Array.from({ length: 400 }, () => 'eco').join(' ');
    // 2,047 bytes is the longest lexeme; ñ is two bytes.
    const longest = 'x'.repeat(2047);
    const tooLong = `${'ñ'.repeat(1023)}xx`;
    const many = Array.from({ length: 80000 }, (_, i) => `w${i}abcdefgh`).join(' ');
    // The size of a tsvector counts positions too: a few distinct words, each many times.
    const positioned = Array.from({ length: 4000 }, (_, i) => `${'p'.repeat(200)}${i % 3000}`).join(' ');
    for (const [id, body] of [[1, long], [2, repeated], [3, `${longest} ${tooLong} corto`], [4, many], [5, positioned]] as const) {
      await client.query(docs.insertSql(), docs.insertParams(id, spanish, ['', body]));
    }
    expect(await ids('docs_search', 'search', docs.match('final', spanish))).toEqual([1]);
    expect(await ids('docs_search', 'search', docs.match('eco', spanish))).toEqual([2]);
    expect(await ids('docs_search', 'search', docs.match('corto', spanish))).toEqual([3]);
    // Queries leave such words out; the row has it all the same.
    expect(await ids('docs_search', 'search', `'${longest}'`)).toEqual([3]);
    expect(await ids('docs_search', 'search', docs.match('w10abcdefgh', spanish))).toEqual([4]);
    expect(await ids('docs_search', 'search', docs.match(`${'p'.repeat(200)}7`, spanish))).toEqual([5]);
  }, 60_000);

  it('rebuilds the tsvectors in place when the analyzer changes, through upgrade', async () => {
    await fresh(docs);
    const runner = postgresRunner(client);
    for (let id = 1; id <= 7; id++) await client.query(docs.insertSql(), docs.insertParams(id, id % 2 ? spanish : german, [`Häuser ${id}`, 'noches']));
    const { sql, params } = docs.writeFingerprintSql();
    await client.query(sql, params);
    expect(await docs.upgrade(runner, { languages: [spanish, german] })).toEqual({ status: 'current', rows: 0, more: false });
    const old = docs.fingerprint.replace(/"analyzer":"[^"]+"/, '"analyzer":"old"');
    await client.query(sql, [docs.name, old]);
    await client.query("UPDATE docs_search SET search = 'x'::tsvector");
    expect(await docs.upgrade(runner, { languages: [spanish, german] })).toEqual({ status: 'stems', rows: 7, more: false });
    expect(await ids('docs_search', 'search', docs.match('haus', german))).toEqual([2, 4, 6]);
    expect(await ids('docs_search', 'search', docs.match('noche', spanish))).toEqual([1, 3, 5, 7]);
    // The same in several calls, each going on from where the one before stopped.
    await client.query(sql, [docs.name, old]);
    await client.query("UPDATE docs_search SET search = 'x'::tsvector");
    for (const [rows, more] of [[3, true], [3, true], [1, false]]) {
      expect(await docs.upgrade(runner, { languages: [spanish, german], batchSize: 2, maxRows: 3 })).toEqual({ status: 'stems', rows, more });
    }
    expect(await docs.upgrade(runner, { languages: [spanish, german] })).toEqual({ status: 'current', rows: 0, more: false });
    expect(await ids('docs_search', 'search', docs.match('haus', german))).toEqual([2, 4, 6]);
    await expect(docs.rebuildStems(runner, { languages: [spanish], batchSize: 2 })).rejects.toThrow(/"de"/);
    expect(docs.status(docs.fingerprint.replace(/"vector":\d+/, '"vector":0'))).toBe('stems');
    expect(docs.status(docs.fingerprint.replace('"search"', '"other"'))).toBe('table');
  });

  it('leaves a row that changed during the rebuild as it is, and rebuilds every other', async () => {
    await fresh(docs);
    const runner = postgresRunner(client);
    const texts = [['Noches', 'uno'], ['Noches', 'uno'], ['Noches', 'uno'], ['ÉTÉ 😀 ', null], ["it's \\ %", ''], ['x', 'y']] as const;
    for (const [i, t] of texts.entries()) await client.query(docs.insertSql(), docs.insertParams(i + 1, i === 5 ? null : spanish, t));
    await client.query("UPDATE docs_search SET search = 'x'");
    let once = true;
    const racing: SqlRunner = {
      ...runner,
      all: async (sql, params) => {
        const rows = await runner.all(sql, params);
        if (once && sql.includes('ORDER BY')) {
          once = false;
          await client.query(docs.insertSql(), docs.insertParams(1, spanish, ['Montañas', 'uno']));
          await client.query(docs.insertSql(), docs.insertParams(2, german, ['Noches', 'uno'])); // only its language
          await client.query(docs.insertSql(), docs.insertParams(3, spanish, ['noches', 'uno'])); // only its case
          await client.query("UPDATE docs_search SET search = 'written' WHERE id = 3");
        }
        return rows;
      },
    };
    await docs.rebuildStems(racing, { languages: [spanish, german], restart: true });
    expect(await ids('docs_search', 'search', docs.match('montaña', spanish))).toEqual([1]);
    expect(await ids('docs_search', 'search', docs.match('noches', german))).toEqual([2]);
    const rows = (await client.query('SELECT id, search::text AS search FROM docs_search ORDER BY id')).rows as { id: number; search: string }[];
    expect(rows[2]?.search).toContain('written');
    expect(rows.filter((r) => r.search === 'x' || r.search === "'x'").map((r) => Number(r.id))).toEqual([]);
  });

  it('runs the migration twice, keeping the fingerprint recorded first', async () => {
    const t = definePostgresTable({ name: 'migrated', columns: ['body'], idType: 'text' });
    for (const sql of t.dropSql()) await client.query(sql);
    for (const sql of t.migrationSql()) await client.query(sql);
    for (const sql of t.migrationSql()) await client.query(sql);
    const { sql, params } = t.readFingerprintSql();
    expect((await client.query(sql, params)).rows[0]?.value).toBe(t.fingerprint);
    await client.query(t.insertSql(), t.insertParams('a-1', french, ["L'été"]));
    expect((await client.query('SELECT id FROM migrated WHERE search @@ $1::tsquery', [t.match('été', french)])).rows).toEqual([{ id: 'a-1' }]);
  });

  it('is current after dropping the table and running the new migration, as the docs say', async () => {
    const t = definePostgresTable({ name: 'migrated', columns: ['body'], idType: 'text' });
    const wider = definePostgresTable({ name: 'migrated', columns: ['body', 'summary'], idType: 'text' });
    for (const sql of t.dropSql()) await client.query(sql);
    for (const sql of t.migrationSql()) await client.query(sql);
    for (const sql of t.dropSql()) await client.query(sql);
    for (const sql of wider.migrationSql()) await client.query(sql);
    expect(await wider.upgrade(postgresRunner(client), { languages: [french] })).toEqual({ status: 'current', rows: 0, more: false });
  });
});

describe('PostgreSQL against FTS5, fuzzed', () => {
  // Words in twelve languages: accents, case, apostrophes, hyphens, inflections, scripts with vowel
  // signs, and languages written without spaces.
  const VOCAB: [Language, string[]][] = [
    [spanish, ['noche', 'Noches', 'nochecita', 'verano', 'VERANOS', 'había', 'habian', 'también', 'tambien', 'café', 'cafes', 'niño', 'ninos', 'de', 'la', 'e-mail', 'coche', 'auto']],
    [french, ["l'avion", 'avions', 'Avion', 'école', 'Écoles', 'ecole', 'été', 'ete', "aujourd'hui", "d'été", 'les', 'café']],
    [hindi, ['किताब', 'किताबें', 'पढ़ीं', 'पढ़ना', 'लड़का', 'लड़के', 'और']],
    [german, ['Häuser', 'Haus', 'Hauses', 'über', 'Uber', 'Straße', 'strasse', 'Mädchen', 'Haus🤣', '20₽', 'Preis₿']],
    [russian, ['столица', 'столицы', 'России', 'Россия', 'ёж', 'ежи', 'Ёлка']],
    [turkish, ['İstanbul', 'istanbul', 'ISTANBUL', 'kitaplar', 'kitap', 'ılık']],
    [arabic, ['الكتاب', 'كتب', 'مكتبة', 'الكتب']],
    [chinese, ['电脑', '计算机', '我们喜欢电脑游戏', '学生', '学生们']],
    [japanese, ['東京', '日本の首都', '東京都', '学生です', 'カタカナ']],
    [thai, ['นักเรียน', 'โรงเรียน', 'ไปโรงเรียน', 'กรุงเทพ']],
    // Letters FTS5 folds and JavaScript's toLowerCase doesn't (final sigma, micro sign, the Greek
    // symbol forms), and capitals FTS5 leaves alone (Georgian Mtavruli): see foldToken.
    [greek, ['οδος', 'ΟΔΟΣ', 'οδοσ', 'δρόμος', 'δρόμοι', 'µικρό', 'μικρός', 'ϐιβλίο', 'βιβλίο']],
    [georgian, ['საქართველო', 'ᲡᲐᲥᲐᲠᲗᲕᲔᲚᲝ', 'ქართული', 'ᲥᲐᲠᲗᲣᲚᲘ']],
  ];
  const ALL = VOCAB.map(([l]) => l);
  let seed = 7;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)] as T;
  const SEPARATORS = [' ', ' ', ', ', ' - ', '. ', ' (', '; ', ''];
  const everyWord = VOCAB.flatMap(([, words]) => words);
  const text = (words: readonly string[], max: number) =>
    Array.from({ length: Math.floor(random() * max) }, () => (random() < 0.1 ? pick(everyWord) : pick(words))).reduce(
      (s, w) => (s ? s + pick(SEPARATORS) + w : w),
      '',
    );
  const synonyms = defineSynonyms(spanish, ['coche, auto, automóvil', 'noche, velada', 'había => existía']);

  const fts = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });
  const pgTable = definePostgresTable({ name: 'docs_pg', columns: ['title', 'body'] });
  const sqlite = new DatabaseSync(':memory:');
  for (const sql of fts.createSql()) sqlite.exec(sql);

  const query = () => {
    const w = () => pick(everyWord);
    const kind = random();
    let q: string;
    let options: MatchOptions = {};
    if (kind < 0.3) q = w();
    else if (kind < 0.5) q = `${w()} ${w()}`;
    else if (kind < 0.6) q = `"${w()} ${w()}"`;
    else if (kind < 0.7) q = `${w()} OR ${w()}`;
    else if (kind < 0.8) q = `${w()} -${w()}`;
    else if (kind < 0.9) {
      const word = [...w()];
      q = word.slice(0, 1 + Math.floor(random() * word.length)).join('');
      options = { prefix: true };
    } else q = `${w()} ${w()} ${w()}`;
    if (random() < 0.4) options = { ...options, mode: 'any' };
    if (random() < 0.3) options = { ...options, stopWords: spanishStopWords };
    if (random() < 0.3) options = { ...options, synonyms };
    const languages = random() < 0.5 ? ALL : [pick(ALL)];
    return { q, options, languages };
  };

  it('every query finds the same rows in both', async () => {
    await fresh(pgTable);
    for (let id = 1; id <= 300; id++) {
      const [language, words] = pick(VOCAB);
      const languages = random() < 0.15 ? [language, pick(ALL)] : language;
      const values = [text(words, 4), text(words, 12)];
      sqlite.prepare(fts.insertSql()).run(...(fts.insertParams(id, languages, values) as (string | number | null)[]));
      await client.query(pgTable.insertSql(), pgTable.insertParams(id, languages, values));
    }
    const failures: string[] = [];
    let found = 0;
    for (let i = 0; i < 1500; i++) {
      const { q, options, languages } = query();
      const m = fts.match(q, languages, options);
      const inFts = m ? (sqlite.prepare('SELECT rowid AS id FROM docs_fts WHERE docs_fts MATCH ?').all(m) as { id: number }[]).map((r) => r.id).sort((a, b) => a - b) : [];
      const tsquery = pgTable.match(q, languages, options);
      const inPg = await ids('docs_pg', 'search', tsquery);
      found += inFts.length;
      if (JSON.stringify(inFts) !== JSON.stringify(inPg)) {
        failures.push(`${q} ${JSON.stringify({ ...options, synonyms: !!options.synonyms, stopWords: !!options.stopWords })} ${languages.length}: FTS5 ${inFts.length}, PostgreSQL ${inPg.length}; ${tsquery}`);
      }
    }
    expect(failures.slice(0, 10)).toEqual([]);
    // Queries find rows often, and not always.
    expect(found).toBeGreaterThan(10000);
  }, 120_000);

  it('no input causes a PostgreSQL error', async () => {
    const CHARS = ['a', 'é', ' ', '"', "'", '\\', '-', '*', '(', ')', '&', '|', '!', ':', '<', '>', 'OR', 'AND', 'NOT', '\u0000', 'ि', '中', 'İ', '́', '😀', '\uD800'];
    for (let i = 0; i < 1500; i++) {
      const q = Array.from({ length: 1 + Math.floor(random() * 10) }, () => pick(CHARS)).join('');
      const options: MatchOptions = { prefix: random() < 0.5, mode: random() < 0.5 ? 'any' : 'all' };
      const tsquery = pgTable.match(q, ALL, options);
      await expect(ids('docs_pg', 'search', tsquery), `${JSON.stringify(q)} → ${tsquery}`).resolves.toBeDefined();
    }
  }, 120_000);
});

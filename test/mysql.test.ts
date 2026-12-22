// The MySQL table: its SQL and query text, and, on the server MYSQL_URL names (MySQL or MariaDB, as
// CI runs them in Docker), that InnoDB keeps every token whole, rebuilding, ranking, and, fuzzed
// against an FTS5 table with the same rows, that every query finds the same rows in both.
import { DatabaseSync } from 'node:sqlite';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defineSearchTable, defineSynonyms, type MatchOptions, type SqlRunner, tokenize } from '../src/index';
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
import { defineMysqlTable, mysqlRunner } from '../src/mysql';
import { spanishStopWords } from '../src/stopwords';

const url = process.env.MYSQL_URL;
let connection: mysql.Connection;
beforeAll(async () => {
  if (url) connection = await mysql.createConnection({ uri: url, charset: 'utf8mb4', allowPublicKeyRetrieval: true, supportBigNumbers: true });
}, 60_000);
afterAll(() => connection?.end());

const query = async (sql: string, params: unknown[] = []) => (await connection.query(sql, params))[0] as Record<string, unknown>[];
/** A fresh table: dropped first, so a server keeps nothing from a run before. */
const fresh = async (table: { createSql(): string[]; dropSql(): string[] }) => {
  for (const sql of table.dropSql()) await query(sql);
  for (const sql of table.createSql()) await query(sql);
};
const ids = async (table: { name: string; matchSql(): string }, q: string | null) =>
  q ? (await query(`SELECT id FROM ${table.name} WHERE ${table.matchSql()}`, [q])).map((r) => Number(r.id)).sort((a, b) => a - b) : [];

describe('defineMysqlTable', () => {
  const docs = defineMysqlTable({ name: 'docs_search', columns: ['title', 'body'] });

  it('gives the SQL to create the table and its FULLTEXT index', () => {
    expect(docs.createSql()).toEqual([
      'CREATE TABLE IF NOT EXISTS fts5_stem_meta (name VARCHAR(255) PRIMARY KEY, value TEXT NOT NULL) DEFAULT CHARSET=utf8mb4',
      'CREATE TABLE IF NOT EXISTS docs_search (id BIGINT PRIMARY KEY, title MEDIUMTEXT, body MEDIUMTEXT, lang VARCHAR(255), ' +
        'search LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL, FULLTEXT KEY docs_search_search (search)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    ]);
    expect(docs.insertSql()).toBe('REPLACE INTO docs_search (id, title, body, lang, search) VALUES (?, ?, ?, ?, ?)');
    expect(docs.matchSql()).toBe('MATCH(search) AGAINST(? IN BOOLEAN MODE)');
    expect(docs.rank()).toBe(docs.matchSql());
  });

  it('refuses bad names and types', () => {
    expect(() => defineMysqlTable({ name: 'a b', columns: ['x'] })).toThrow(RangeError);
    expect(() => defineMysqlTable({ name: 't', columns: [] })).toThrow(RangeError);
    expect(() => defineMysqlTable({ name: 't', columns: ['x', 'X'] })).toThrow(RangeError);
    expect(() => defineMysqlTable({ name: 't', columns: ['search'] })).toThrow(RangeError);
    expect(() => defineMysqlTable({ name: 't', columns: ['x'], idType: 'INT; DROP TABLE t' })).toThrow(RangeError);
    expect(defineMysqlTable({ name: 't', columns: ['x'], idType: 'VARCHAR(64)' }).createSql()[1]).toContain('id VARCHAR(64) PRIMARY KEY');
    // TypeScript refuses a name that isn't a column; JavaScript gets the error at run time.
    // @ts-expect-error y isn't a column
    expect(() => defineMysqlTable({ name: 't', columns: ['x'], weights: { y: 2 } })).toThrow(/isn't a column/);
    expect(defineMysqlTable({ name: 't', columns: ['x'] }).orderBySql()).toBe('MATCH(search) AGAINST(? IN BOOLEAN MODE) DESC');
    for (const w of [0, 1.5, 21]) expect(() => defineMysqlTable({ name: 't', columns: ['x'], weights: { x: w } })).toThrow(/whole numbers/);
  });

  it('writes words as FTS5 folds them, and tagged stems, with a gap after each column', () => {
    expect(docs.searchText(spanish, ['Noches', "Café l'été"])).toBe('0wnoches 0x 0wcafe 0wl 0wete 0x 0sesnoch 0x 0sescaf 0seslet 0x');
    // A token that folds to nothing (a lone combining mark) keeps its place, so "a b" isn't a phrase here.
    expect(docs.searchText(null, ['a \u0301 b', ''])).toBe('0wa 0x 0wb 0x 0x 0x 0x');
  });

  it('writes a column as many times as its weight, and records the weights in the fingerprint', () => {
    const weighted = defineMysqlTable({ name: 'docs_search', columns: ['title', 'body'], weights: { title: 2 } });
    expect(weighted.searchText(spanish, ['Noches', 'Café'])).toBe('0wnoches 0x 0wnoches 0x 0wcafe 0x 0sesnoch 0x 0sesnoch 0x 0sescaf 0x');
    expect(docs.status(weighted.fingerprint)).toBe('stems');
  });

  it('writes out the characters InnoDB would split a word on', () => {
    const one = defineMysqlTable({ name: 'one', columns: ['body'] });
    // U+0620 is a letter MySQL's tables don't know; an emoji isn't a token character, and is dropped.
    expect(one.searchText(null, ['\u0620ب 𠀋x'])).toBe('0w_017kب 0w_2t57x 0x 0x');
    // A token longer than InnoDB's 84 characters stays a gap.
    expect(one.searchText(null, [`${'a'.repeat(82)} ${'b'.repeat(83)}`])).toBe(`0w${'a'.repeat(82)} 0x 0x 0x`);
  });

  it('builds a boolean mode query from the words typed, and none from syntax', () => {
    expect(docs.match("it's a \\ & | ! <-> :* (x) + - ~ > < @2", spanish)).toBe(
      '+("0wit 0ws" 0sesits) +(0wa 0sesa) +(0wx 0sesx) +(0w2 0ses2)',
    );
    expect(docs.match('noches OR verano -playa', spanish, { mode: 'any' })).toBe('+((0wnoches 0sesnoch) (0wverano 0sesveran)) -(0wplaya 0sesplay)');
    expect(docs.match('"noches de verano"', spanish)).toBe('+"0wnoches 0wde 0wverano"');
    // A phrase that ends in a prefix: the words before it as a phrase, and the prefix.
    expect(docs.match("l'avio", french, { prefix: true })).toBe('+((+0wl +0wavio*) 0sfravio)');
    expect(docs.match('', spanish)).toBeNull();
    expect(docs.match('-solo', spanish)).toBeNull();
    expect(docs.match('a'.repeat(83), null)).toBeNull();
  });
});

describe.skipIf(!url)('defineMysqlTable on a server', { timeout: 120_000 }, () => {
  const docs = defineMysqlTable({ name: 'docs_search', columns: ['title', 'body'] });

  it('keeps every token whole: InnoDB splits none of the characters the package leaves as they are', async () => {
    const t = defineMysqlTable({ name: 'chars', columns: ['body'] });
    await fresh(t);
    const re = /[\p{L}\p{N}\p{Co}\p{M}]/u;
    const rows: [number, string, string, string, string][] = [];
    for (let cp = 0x80; cp <= 0x10ffff; cp += cp > 0xffff ? 97 : 1) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const ch = String.fromCodePoint(cp);
      if (re.test(ch)) rows.push([cp, '', '', '', `0wqa${t.searchText(null, [ch]).split(' ')[0]?.slice(2)}qqb`]);
    }
    for (let i = 0; i < rows.length; i += 5000) await query(`INSERT INTO chars (id, body, lang, search) VALUES ?`, [rows.slice(i, i + 5000).map(([id, , , , s]) => [id, '', '', s])]);
    // A character split on would leave "qqb" as a token of its own.
    expect(await query("SELECT id FROM chars WHERE MATCH(search) AGAINST('+qqb' IN BOOLEAN MODE)")).toEqual([]);
    expect((await query("SELECT count(*) AS n FROM chars WHERE MATCH(search) AGAINST('0wqa*' IN BOOLEAN MODE)"))[0]?.n).toBe(rows.length);
  });

  it('finds rows, replaces a row inserted again, and ranks by relevance', async () => {
    await fresh(docs);
    const rows: [number, string, string][] = [
      [1, 'Las noches de verano', 'Calor y playa'],
      [2, 'Invierno', 'Una noche fría'],
      [3, 'Playa', 'Arena'],
    ];
    for (const [id, title, body] of rows) await query(docs.insertSql(), docs.insertParams(id, spanish, [title, body]));
    expect(await ids(docs, docs.match('noche', spanish))).toEqual([1, 2]);
    expect(await ids(docs, docs.match('"noches de verano"', spanish))).toEqual([1]);
    expect(await ids(docs, docs.match('verano playa', spanish))).toEqual([1]);
    expect(await ids(docs, docs.match('verano playa', spanish, { mode: 'any' }))).toEqual([1, 3]);
    // No phrase runs from the title into the body.
    expect(await ids(docs, docs.match('"verano calor"', spanish))).toEqual([]);
    // Words InnoDB would leave out: too short, and on its list of stop words.
    expect(await ids(docs, docs.match('y', spanish))).toEqual([1]);
    expect(await ids(docs, docs.match('"noches de"', spanish))).toEqual([1]);
    await query(docs.insertSql(), docs.insertParams(3, spanish, ['Montaña', 'Nieve']));
    expect(await ids(docs, docs.match('playa', spanish))).toEqual([1]);
    const q = docs.match('noche fría', spanish, { mode: 'any' });
    const ranked = await query(`SELECT id FROM docs_search WHERE ${docs.matchSql()} ORDER BY ${docs.rank()} DESC`, [q, q]);
    expect(ranked.map((r) => Number(r.id))).toEqual([2, 1]);
    await query(docs.deleteSql(), [2]);
    expect(await ids(docs, docs.match('noche', spanish))).toEqual([1]);
  });

  it('rebuilds the search text in place when the analyzer changes, through upgrade', async () => {
    await fresh(docs);
    const runner = mysqlRunner(connection);
    for (let id = 1; id <= 7; id++) await query(docs.insertSql(), docs.insertParams(id, id % 2 ? spanish : german, [`Häuser ${id}`, 'noches']));
    const { sql, params } = docs.writeFingerprintSql();
    await query(sql, params);
    expect(await docs.upgrade(runner, { languages: [spanish, german] })).toEqual({ status: 'current', rows: 0, more: false });
    const old = docs.fingerprint.replace(/"analyzer":"[^"]+"/, '"analyzer":"old"');
    await query(sql, [docs.name, old]);
    await query("UPDATE docs_search SET search = 'x'");
    expect(await docs.upgrade(runner, { languages: [spanish, german] })).toEqual({ status: 'stems', rows: 7, more: false });
    expect(await ids(docs, docs.match('haus', german))).toEqual([2, 4, 6]);
    expect(await ids(docs, docs.match('noche', spanish))).toEqual([1, 3, 5, 7]);
    // The same in several calls, each going on from where the one before stopped.
    await query(sql, [docs.name, old]);
    await query("UPDATE docs_search SET search = 'x'");
    for (const [rows, more] of [[3, true], [3, true], [1, false]]) {
      expect(await docs.upgrade(runner, { languages: [spanish, german], batchSize: 2, maxRows: 3 })).toEqual({ status: 'stems', rows, more });
    }
    expect(await docs.upgrade(runner, { languages: [spanish, german] })).toEqual({ status: 'current', rows: 0, more: false });
    expect(await ids(docs, docs.match('haus', german))).toEqual([2, 4, 6]);
    await expect(docs.rebuildStems(runner, { languages: [spanish], batchSize: 2 })).rejects.toThrow(/"de"/);
    expect(docs.status(docs.fingerprint.replace(/"text":\d+/, '"text":0'))).toBe('stems');
    expect(docs.status(docs.fingerprint.replace('"search"', '"other"'))).toBe('table');
  });

  it('leaves a row that changed during the rebuild as it is, and rebuilds every other', async () => {
    await fresh(docs);
    const runner = mysqlRunner(connection);
    const texts = [['Noches', 'uno'], ['Noches', 'uno'], ['Noches', 'uno'], ['ÉTÉ 😀 ', null], ["it's \\ %", ''], ['x', 'y']] as const;
    for (const [i, t] of texts.entries()) await query(docs.insertSql(), docs.insertParams(i + 1, i === 5 ? null : spanish, t));
    await query("UPDATE docs_search SET search = 'x'");
    let once = true;
    const racing: SqlRunner = {
      ...runner,
      all: async (sql, params) => {
        const rows = await runner.all(sql, params);
        if (once && sql.includes('ORDER BY')) {
          once = false;
          await query(docs.insertSql(), docs.insertParams(1, spanish, ['Montañas', 'uno']));
          await query(docs.insertSql(), docs.insertParams(2, german, ['Noches', 'uno'])); // only its language
          await query(docs.insertSql(), docs.insertParams(3, spanish, ['noches', 'uno'])); // only its case
          await query("UPDATE docs_search SET search = 'written' WHERE id = 3");
        }
        return rows;
      },
    };
    await docs.rebuildStems(racing, { languages: [spanish, german], restart: true });
    expect(await ids(docs, docs.match('montaña', spanish))).toEqual([1]);
    expect(await ids(docs, docs.match('noches', german))).toEqual([2]);
    const rows = await query('SELECT id, search FROM docs_search ORDER BY id') as { id: number; search: string }[];
    expect(rows[2]?.search).toContain('written');
    expect(rows.filter((r) => r.search === 'x' || r.search === "'x'").map((r) => Number(r.id))).toEqual([]);
  });

  it('runs the migration twice, keeping the fingerprint recorded first', async () => {
    const t = defineMysqlTable({ name: 'migrated', columns: ['body'], idType: 'VARCHAR(64)' });
    for (const sql of t.dropSql()) await query(sql);
    for (const sql of t.migrationSql()) await query(sql);
    for (const sql of t.migrationSql()) await query(sql);
    const { sql, params } = t.readFingerprintSql();
    expect((await query(sql, params))[0]?.value).toBe(t.fingerprint);
    await query(t.insertSql(), t.insertParams('a-1', french, ["L'été"]));
    expect(await query(`SELECT id FROM migrated WHERE ${t.matchSql()}`, [t.match('été', french)])).toEqual([{ id: 'a-1' }]);
  });

  it('is current after dropping the table and running the new migration, as the docs say', async () => {
    const t = defineMysqlTable({ name: 'migrated', columns: ['body'], idType: 'VARCHAR(64)' });
    const wider = defineMysqlTable({ name: 'migrated', columns: ['body', 'summary'], idType: 'VARCHAR(64)' });
    for (const sql of t.dropSql()) await query(sql);
    for (const sql of t.migrationSql()) await query(sql);
    for (const sql of t.dropSql()) await query(sql);
    for (const sql of wider.migrationSql()) await query(sql);
    expect(await wider.upgrade(mysqlRunner(connection), { languages: [french] })).toEqual({ status: 'current', rows: 0, more: false });
  });
});

describe.skipIf(!url)('MySQL against FTS5, fuzzed', () => {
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
    [chinese, ['电脑', '计算机', '我们喜欢电脑游戏', '学生', '学生们', '𠀋']],
    [japanese, ['東京', '日本の首都', '東京都', '学生です', 'カタカナ']],
    [thai, ['นักเรียน', 'โรงเรียน', 'ไปโรงเรียน', 'กรุงเทพ']],
    // Letters FTS5 folds and JavaScript's toLowerCase doesn't (final sigma, micro sign, the Greek
    // symbol forms), and capitals FTS5 leaves alone (Georgian Mtavruli): see foldToken.
    [greek, ['οδος', 'ΟΔΟΣ', 'οδοσ', 'δρόμος', 'δρόμοι', 'µικρό', 'μικρός', 'ϐιβλίο', 'βιβλίο']],
    [georgian, ['საქართველო', 'ᲡᲐᲥᲐᲠᲗᲕᲔᲚᲝ', 'ქართული', 'ᲥᲐᲠᲗᲣᲚᲘ']],
  ];
  const ALL = VOCAB.map(([l]) => l);
  let seed = Number(process.env.FUZZ_SEED ?? 7);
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
  const table = defineMysqlTable({ name: 'docs_my', columns: ['title', 'body'], weights: { title: 3 } });
  const sqlite = new DatabaseSync(':memory:');
  for (const sql of fts.createSql()) sqlite.exec(sql);

  const randomQuery = () => {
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

  it('every query finds the same rows in both, but a phrase ending in a prefix, which finds more', async () => {
    await fresh(table);
    // Rows with a word MySQL may not index: over 84 characters once written out, as a few
    // letters run together can be (each Georgian capital takes 5). The README says so.
    const longRows = new Set<number>();
    for (let id = 1; id <= 300; id++) {
      const [language, words] = pick(VOCAB);
      const languages = random() < 0.15 ? [language, pick(ALL)] : language;
      const values = [text(words, 4), text(words, 12)];
      if (values.some((v) => tokenize(v).some((t) => [...t.token].length > 16))) longRows.add(id);
      sqlite.prepare(fts.insertSql()).run(...(fts.insertParams(id, languages, values) as (string | number | null)[]));
      await query(table.insertSql(), table.insertParams(id, languages, values));
    }
    const failures: string[] = [];
    let found = 0;
    let wider = 0;
    let tooLong = 0;
    for (let i = 0; i < Number(process.env.FUZZ_QUERIES ?? 1500); i++) {
      const { q, options, languages } = randomQuery();
      const m = fts.match(q, languages, options);
      const inFts = m ? (sqlite.prepare('SELECT rowid AS id FROM docs_fts WHERE docs_fts MATCH ?').all(m) as { id: number }[]).map((r) => r.id).sort((a, b) => a - b) : [];
      const boolean = table.match(q, languages, options);
      const inMysql = await ids(table, boolean);
      found += inFts.length;
      if (JSON.stringify(inFts) === JSON.stringify(inMysql)) continue;
      // The one difference: a phrase that ends in a prefix is its words anywhere in the row.
      const prefixPhrase = /\(\+[^()]*\*\)/.test(boolean ?? '');
      if (prefixPhrase && !boolean?.includes(' -') && inFts.every((id) => inMysql.includes(id))) {
        wider++;
        continue;
      }
      // MySQL's limit: what FTS5 alone finds is in rows with a word too long for InnoDB.
      if (inMysql.every((id) => inFts.includes(id)) && inFts.every((id) => inMysql.includes(id) || longRows.has(id))) {
        tooLong++;
        continue;
      }
      failures.push(`${q} ${JSON.stringify({ ...options, synonyms: !!options.synonyms, stopWords: !!options.stopWords })} ${languages.length}: FTS5 ${inFts.length}, MySQL ${inMysql.length}; ${boolean}`);
    }
    expect(failures.slice(0, 10)).toEqual([]);
    // Queries find rows often, and not always.
    expect(found).toBeGreaterThan(10000);
    expect(wider).toBeLessThan(100);
    expect(tooLong).toBeLessThan(50);
  }, 300_000);

  it('no input causes a MySQL error', async () => {
    const CHARS = ['a', 'é', ' ', '"', "'", '\\', '-', '+', '~', '@', '*', '(', ')', '<', '>', 'OR', 'AND', 'NOT', '\u0000', 'ि', '中', 'İ', '́', '😀', '\uD800', '𠀋'];
    for (let i = 0; i < 1500; i++) {
      const q = Array.from({ length: 1 + Math.floor(random() * 10) }, () => pick(CHARS)).join('');
      const options: MatchOptions = { prefix: random() < 0.5, mode: random() < 0.5 ? 'any' : 'all' };
      const boolean = table.match(q, ALL, options);
      await expect(ids(table, boolean), `${JSON.stringify(q)} → ${boolean}`).resolves.toBeDefined();
    }
  }, 300_000);
});

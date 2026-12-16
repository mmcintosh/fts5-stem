import { ANALYZER_VERSION, type Analyzer, createAnalyzer, type TextInput } from './analyzer';
import type { Language } from './language';
import { createHighlighter, type Highlighter } from './highlight';
import { foldDiacritics, stopWordKey } from './normalize';
import { type ParseOptions, type ParsedQuery, parseQuery, type QueryTerm } from './query';

/**
 * The FTS5 tokenizer for search tables. `categories 'L* N* Co M*'` keeps combining marks inside
 * words: without it, unicode61 splits Hindi, Nepali, Tamil and Thai words at every vowel sign, and
 * a stem would be indexed as several tokens. `remove_diacritics 2` folds Latin accents.
 */
export const TOKENIZER = "unicode61 remove_diacritics 2 categories 'L* N* Co M*'";

/** The table that records each search table's fingerprint (see {@link SearchTable.isStale}). */
export const META_TABLE = 'fts5_stem_meta';

export interface SearchTableOptions {
  /** The FTS5 table's name. Letters, digits and underscores. */
  name: string;
  /** The text columns, for example `['title', 'body']`. Each gets a stem column next to it. */
  columns: readonly string[];
  /** The suffix of each stem column's name. Default `_stem`. */
  stemSuffix?: string;
  /**
   * An unindexed column, last in the table, that records each row's language codes, so the stems
   * can be rebuilt from the table alone ({@link SearchTable.rebuildStems}). Default `lang`.
   */
  languageColumn?: string;
  /** Tag stems with their language code. Default true; see {@link AnalyzerOptions.tag}. */
  tag?: boolean;
  /** The FTS5 tokenizer. Default {@link TOKENIZER}. */
  tokenizer?: string;
}

/** Which languages a row or a query is in: one, several (a query), or none (exact matching only). */
export type Languages = Language | readonly Language[] | null | undefined;

export interface MatchOptions extends ParseOptions {
  /**
   * `all`: every word must match (the default, as search boxes usually behave). `any`: one word is
   * enough. Either way, words joined by `OR` count as one, and excluded words must not match.
   */
  mode?: 'all' | 'any';
  /**
   * Words to leave out of the query, unless every word is one of them: a list from
   * `fts5-stem/stopwords`, or your own. Removing very common words makes "any word" queries
   * much faster on large tables. Compared after case and accent folding ({@link stopWordKey}).
   * Only plain words are left out: never words in a phrase, after `OR`, excluded or being typed.
   * Treated as unchanging: the folded form of each set is kept for the next query.
   */
  stopWords?: ReadonlySet<string>;
}

/**
 * What a stored fingerprint means for the table (see {@link SearchTable.status}):
 * - `current`: nothing to do.
 * - `stems`: the analyzer or the tag option changed, or no fingerprint was recorded. Rebuild the
 *   stem columns in place with {@link SearchTable.rebuildStems}.
 * - `table`: the tokenizer or the columns changed. Drop the table ({@link SearchTable.dropSql}),
 *   create it again and refill it from your own data.
 */
export type IndexStatus = 'current' | 'stems' | 'table';

/**
 * Runs SQL for {@link SearchTable.rebuildStems}, {@link SearchTable.upgrade} and a word list, over
 * whichever SQLite client you use. `d1Runner`, `durableObjectRunner` and `sqliteRunner` make one for D1,
 * Durable Objects and `node:sqlite`, `better-sqlite3` or `bun:sqlite`; for another client:
 *
 * ```ts
 * const runner = {
 *   all: async (sql, params) => (await client.query(sql, params)).rows,
 *   run: (sql, params) => client.query(sql, params),
 * };
 * ```
 */
export interface SqlRunner {
  /** Runs a query and returns its rows as objects. */
  all(sql: string, params: readonly SqlValue[]): Promise<readonly Record<string, unknown>[]> | readonly Record<string, unknown>[];
  /** Runs a statement. */
  run(sql: string, params: readonly SqlValue[]): unknown;
  /** Runs several statements together (D1's batch, or a transaction). Optional: run is used instead. */
  batch?(statements: readonly { sql: string; params: readonly SqlValue[] }[]): unknown;
}

/** A value bound to a SQL parameter. */
export type SqlValue = string | number | bigint | null;

export interface RebuildOptions {
  /** The languages the rows may be in; each row's codes are looked up here. */
  languages: readonly Language[];
  /** Rows read and updated at a time. Default 100. */
  batchSize?: number;
}

/** What {@link SearchTable.upgrade} found, and the rows it rebuilt. */
export interface UpgradeResult {
  /** The status before the upgrade. After it, `stems` is `current`; `table` is unchanged. */
  status: IndexStatus;
  /** The rows whose stems were rebuilt: 0 unless the status was `stems`. */
  rows: number;
}

export interface RankOptions {
  /** Each text column's weight. Columns not listed weigh 1. */
  weights?: Readonly<Record<string, number>>;
  /**
   * The stem columns' weight, as a multiple of their text columns' weights. Default 4: on MIRACL
   * it beat 1 in all nine languages measured, by 0.012 to 0.042 nDCG@10. 8 scored slightly higher
   * in Indonesian, Arabic and Finnish, and lower in Hindi and Persian.
   */
  stemWeight?: number;
}

export interface SearchTable {
  readonly name: string;
  readonly columns: readonly string[];
  readonly stemColumns: readonly string[];
  /** The unindexed column with each row's language codes. */
  readonly languageColumn: string;
  /**
   * What the stored index depends on: the analyzer version, the tag option, the tokenizer and the
   * columns. See {@link SearchTable.status}.
   */
  readonly fingerprint: string;
  /** SQL to create the meta table and the FTS5 table (if they don't exist). Run each in order. */
  createSql(): string[];
  /**
   * The statements of a migration that creates the table: createSql() and the fingerprint, as
   * literal SQL with no parameters. Without semicolons: join them as your migration tool expects
   * (see docs/migrations.md). A fingerprint already recorded is kept, so a table that already
   * exists keeps the status of the stems it has.
   */
  migrationSql(): string[];
  /** SQL to drop the FTS5 table, when {@link SearchTable.status} says `table`. */
  dropSql(): string;
  /** SQL and parameters to record the current fingerprint, after (re)building the index. */
  writeFingerprint(): { sql: string; params: [string, string] };
  /** SQL and parameters to read the stored fingerprint: one row with a `value` column, or none. */
  readFingerprint(): { sql: string; params: [string] };
  /** What the stored fingerprint (from readFingerprint) means for the table: see {@link IndexStatus}. */
  status(stored: string | null | undefined): IndexStatus;
  /** True unless {@link SearchTable.status} is `current`. */
  isStale(stored: string | null | undefined): boolean;
  /**
   * Recomputes every row's stems from its text and recorded languages, in batches, then records
   * the fingerprint. Returns the number of rows. Rows whose language isn't in `languages` throw.
   */
  rebuildStems(runner: SqlRunner, options: RebuildOptions): Promise<number>;
  /**
   * Brings the index up to date where it can, for example after an upgrade of this package: reads
   * the stored fingerprint and, if the status is `stems`, rebuilds the stems in place. With
   * `table`, changes nothing: only a new table will do. Expects the tables to exist.
   */
  upgrade(runner: SqlRunner, options: RebuildOptions): Promise<UpgradeResult>;
  /** The stem column values for one row, in order, given the row's text values in column order. */
  stemValues(languages: Languages, values: readonly TextInput[]): string[];
  /** `INSERT INTO <name>(rowid, <columns>, <stem columns>, <language column>) VALUES (?, …)`. */
  insertSql(): string;
  /** The parameters for insertSql: rowid, the text values (as NFC), their stems, the language codes. */
  insertParams(rowid: number | bigint, languages: Languages, values: readonly TextInput[]): SqlValue[];
  /**
   * A MATCH expression for a search box query, or null when it has no words to look for (don't
   * run the query then): no words, or only excluded ones.
   * Reads phrases, exclusions, OR and a prefix as {@link MatchOptions} describes. Safe for any
   * input: words are always quoted, never read as FTS5 syntax, and no input matches every row.
   */
  match(query: TextInput, languages: Languages, options?: MatchOptions): string | null;
  /**
   * Marks what {@link SearchTable.match}, given the same arguments, matched in a row's text, for
   * highlighting and snippets. Make one per query and use it for every row and column:
   *
   * ```ts
   * const marks = docs.highlighter(userInput, spanish);
   * const pieces = marks.snippet(row.body, { length: 200 }); // [{ text, hit }, …]
   * ```
   */
  highlighter(query: TextInput, languages: Languages, options?: MatchOptions): Highlighter;
  /** A `bm25(<name>, …)` expression with a weight for every column, for ORDER BY (lower is better). */
  rank(options?: RankOptions): string;
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const checkIdentifier = (kind: string, value: string) => {
  if (!IDENTIFIER.test(value)) throw new RangeError(`${kind} must be letters, digits and underscores, got "${value}"`);
};
const toArray = (languages: Languages): readonly Language[] =>
  languages ? ((Array.isArray(languages) ? languages : [languages]) as readonly Language[]) : [];
/**
 * Text as stored in the exact columns: NFC. FTS5 removes accents from a decomposed Cyrillic or Greek
 * letter but not from the composed one, so NFD text would not match a query typed in NFC.
 */
const toStored = (value: TextInput) => (typeof value === 'string' ? value.normalize('NFC') : (value ?? null));
/** Each stop word set's words as stopWordKey gives them, worked out once per set. */
const stopKeyCache = new WeakMap<ReadonlySet<string>, ReadonlySet<string>>();
export const stopKeys = (set: ReadonlySet<string>) => {
  let keys = stopKeyCache.get(set);
  if (!keys) {
    keys = new Set([...set].map(stopWordKey));
    stopKeyCache.set(set, keys);
  }
  return keys;
};
/** A SQL string literal: single quotes doubled. */
const sqlString = (s: string) => `'${s.replaceAll("'", "''")}'`;

/** An FTS5 string: double quotes doubled, NUL removed (it ends the string early in FTS5). */
export const quote = (text: string) => `"${text.replaceAll('\u0000', '').replaceAll('"', '""')}"`;

/**
 * The groups and exclusions match() searches for: a word required twice is required once, and stop
 * words are left out of plain single-word groups, unless that would leave nothing.
 */
const plan = (parsed: ParsedQuery, stopWords: ReadonlySet<string> | undefined) => {
  // As FTS5 compares words: after case and accent folding. Only single-term groups: a term in an
  // OR group means something else, and stays.
  const seen = new Set<string>();
  const key = (t: QueryTerm) => `${t.phrase ? '"' : ''}${t.words.map((w) => foldDiacritics(w.toLowerCase())).join(' ')}${t.prefix ? '*' : ''}`;
  let groups = parsed.groups.filter((g) => {
    if (g.length > 1) return true;
    const k = key(g[0] as QueryTerm);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (stopWords?.size) {
    const keys = stopKeys(stopWords);
    const plain = (g: readonly QueryTerm[]) => g.length === 1 && !g[0]?.phrase && !g[0]?.prefix;
    const kept = groups.filter((g) => !(plain(g) && keys.has(stopWordKey(g[0]?.words[0] as string))));
    if (kept.length) groups = kept;
  }
  return { groups, excluded: parsed.excluded };
};

/**
 * Describes an FTS5 search table with a stem column for each text column, and gives the SQL to
 * create, fill and query it. It runs no SQL itself, so it works with any SQLite client: D1,
 * Durable Object storage, node:sqlite, better-sqlite3, Bun, Deno.
 *
 * ```ts
 * const docs = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });
 * for (const sql of docs.createSql()) await db.exec(sql);
 * await db.prepare(docs.insertSql()).bind(...docs.insertParams(id, spanish, [title, body])).run();
 * const match = docs.match(userInput, spanish);
 * if (match) {
 *   const sql = `SELECT rowid FROM docs_fts WHERE docs_fts MATCH ? ORDER BY ${docs.rank({ weights: { title: 5 } })} LIMIT 20`;
 *   const { results } = await db.prepare(sql).bind(match).all();
 * }
 * ```
 */
export function defineSearchTable(options: SearchTableOptions): SearchTable {
  const { name, columns, stemSuffix = '_stem', languageColumn = 'lang', tag = true, tokenizer = TOKENIZER } = options;
  checkIdentifier('Table name', name);
  if (!columns.length) throw new RangeError('A search table needs at least one column');
  for (const c of columns) checkIdentifier('Column name', c);
  const stemColumns = columns.map((c) => `${c}${stemSuffix}`);
  for (const c of stemColumns) checkIdentifier('Stem column name', c);
  checkIdentifier('Language column name', languageColumn);
  const allColumns = [...columns, ...stemColumns, languageColumn];
  if (new Set(allColumns.map((c) => c.toLowerCase())).size !== allColumns.length) {
    throw new RangeError('Column names must be unique (SQLite ignores case)');
  }
  if (tokenizer.includes('"')) throw new RangeError('The tokenizer must not contain double quotes');

  // Table: what only a new table changes. Stems: what rebuilding the stem columns changes.
  const tablePart = { tokenizer, columns, stemColumns, languageColumn };
  const stemsPart = { analyzer: ANALYZER_VERSION, tag };
  const fingerprint = JSON.stringify({ ...stemsPart, ...tablePart });
  const status = (stored: string | null | undefined): IndexStatus => {
    if (stored === fingerprint) return 'current';
    if (stored === null || stored === undefined) return 'stems';
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(stored);
    } catch {
      return 'table';
    }
    const same = (part: Record<string, unknown>) =>
      Object.entries(part).every(([k, v]) => JSON.stringify(parsed?.[k]) === JSON.stringify(v));
    return same(tablePart) ? 'stems' : 'table';
  };
  const analyzers = new Map<string, Analyzer>();
  const analyzerFor = (language: Language) => {
    let a = analyzers.get(language.code);
    if (!a) {
      a = createAnalyzer(language, { tag });
      analyzers.set(language.code, a);
    }
    return a;
  };
  const exactSet = `{${columns.join(' ')}}`;
  const stemSet = `{${stemColumns.join(' ')}}`;

  const codes = (languages: Languages) => {
    const list = toArray(languages);
    return list.length ? list.map((l) => l.code).join(' ') : null;
  };
  const stemValues = (languages: Languages, values: readonly TextInput[]) => {
    if (values.length !== columns.length) throw new RangeError(`Expected ${columns.length} values, got ${values.length}`);
    const list = toArray(languages).map(analyzerFor);
    return values.map((v) => list.map((a) => a.analyzeText(v)).filter(Boolean).join(' '));
  };

  const createSql = () => [
    `CREATE TABLE IF NOT EXISTS ${META_TABLE} (name TEXT PRIMARY KEY, value TEXT NOT NULL)`,
    `CREATE VIRTUAL TABLE IF NOT EXISTS ${name} USING fts5(${[...columns, ...stemColumns].join(', ')}, ${languageColumn} UNINDEXED, tokenize = "${tokenizer}")`,
  ];
  const readFingerprint = () => ({ sql: `SELECT value FROM ${META_TABLE} WHERE name = ?`, params: [name] as [string] });
  const writeFingerprint = () => ({
    sql: `INSERT INTO ${META_TABLE} (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value`,
    params: [name, fingerprint] as [string, string],
  });

  const rebuildStems = async (runner: SqlRunner, { languages, batchSize = 100 }: RebuildOptions) => {
    if (!Number.isInteger(batchSize) || batchSize < 1) throw new RangeError(`batchSize must be a positive integer, got ${batchSize}`);
    // Keyset pagination: each batch starts after the last rowid of the one before.
    const select = `SELECT rowid AS id, ${[...columns, languageColumn].join(', ')} FROM ${name}`;
    const first = `${select} ORDER BY rowid LIMIT ?`;
    const next = `${select} WHERE rowid > ? ORDER BY rowid LIMIT ?`;
    const update = `UPDATE ${name} SET ${stemColumns.map((c) => `${c} = ?`).join(', ')} WHERE rowid = ?`;
    const byCode = (code: string) => {
      const language = languages.find((l) => l.code === code);
      if (!language) throw new RangeError(`A row of ${name} is in "${code}", which isn't among the languages given`);
      return language;
    };
    let last: SqlValue | undefined;
    let count = 0;
    for (;;) {
      const rows = await (last === undefined ? runner.all(first, [batchSize]) : runner.all(next, [last, batchSize]));
      if (!rows.length) break;
      const statements = rows.map((row) => {
        const recorded = row[languageColumn];
        const rowLanguages = typeof recorded === 'string' ? recorded.split(' ').filter(Boolean).map(byCode) : [];
        const values = columns.map((c) => {
          const v = row[c];
          return typeof v === 'string' ? v : null;
        });
        return { sql: update, params: [...stemValues(rowLanguages, values), row.id as SqlValue] };
      });
      if (runner.batch) await runner.batch(statements);
      else for (const s of statements) await runner.run(s.sql, s.params);
      count += rows.length;
      last = rows[rows.length - 1]?.id as SqlValue;
      if (rows.length < batchSize) break;
    }
    const { sql, params } = writeFingerprint();
    await runner.run(sql, params);
    return count;
  };

  const upgrade = async (runner: SqlRunner, rebuildOptions: RebuildOptions): Promise<UpgradeResult> => {
    const { sql, params } = readFingerprint();
    const stored = (await runner.all(sql, params))[0]?.value;
    const found = status(typeof stored === 'string' ? stored : null);
    return { status: found, rows: found === 'stems' ? await rebuildStems(runner, rebuildOptions) : 0 };
  };

  return {
    name,
    columns,
    stemColumns,
    languageColumn,
    fingerprint,
    createSql,
    // ON CONFLICT DO NOTHING: an existing table keeps the fingerprint its stems were built with.
    migrationSql: () => [
      ...createSql(),
      `INSERT INTO ${META_TABLE} (name, value) VALUES (${sqlString(name)}, ${sqlString(fingerprint)}) ON CONFLICT (name) DO NOTHING`,
    ],
    dropSql: () => `DROP TABLE IF EXISTS ${name}`,
    writeFingerprint,
    readFingerprint,
    status,
    isStale: (stored) => status(stored) !== 'current',
    rebuildStems,
    upgrade,
    stemValues,
    insertSql: () =>
      `INSERT INTO ${name} (rowid, ${allColumns.join(', ')}) VALUES (?${', ?'.repeat(allColumns.length)})`,
    insertParams: (rowid, languages, values) => [rowid, ...values.map(toStored), ...stemValues(languages, values), codes(languages)],
    match: (query, languages, matchOptions = {}) => {
      const list = toArray(languages).map(analyzerFor);
      const { groups, excluded } = plan(parseQuery(query, matchOptions), matchOptions.stopWords);
      const term = (t: QueryTerm) => {
        const exact = `${exactSet} : ${quote(t.words.join(' '))}${t.prefix ? '*' : ''}`;
        if (t.phrase) return `(${exact})`;
        const word = t.words[0] as string;
        const stems = [...new Set(list.flatMap((a) => a.analyzeQuery(word)))];
        return stems.length ? `(${exact} OR ${stemSet} : (${stems.map(quote).join(' OR ')}))` : `(${exact})`;
      };
      const group = (g: readonly QueryTerm[]) => (g.length === 1 ? term(g[0] as QueryTerm) : `(${g.map(term).join(' OR ')})`);
      if (!groups.length) return null;
      const positive = groups.map(group).join(matchOptions.mode === 'any' ? ' OR ' : ' AND ');
      if (!excluded.length) return positive;
      // FTS5's NOT needs something on its left: a query of exclusions alone returned null above.
      return `(${positive}) NOT (${excluded.map(term).join(' OR ')})`;
    },
    highlighter: (query, languages, matchOptions = {}) => {
      const { groups } = plan(parseQuery(query, matchOptions), matchOptions.stopWords);
      const analyzersFor = (l: Languages) => toArray(l).map(analyzerFor);
      return createHighlighter(groups.flat(), analyzersFor(languages), analyzersFor);
    },
    rank: ({ weights = {}, stemWeight = 4 } = {}) => {
      const w = columns.map((c) => weights[c] ?? 1);
      for (const x of [...w, stemWeight]) {
        if (!Number.isFinite(x) || x < 0) throw new RangeError(`Weights must be finite and not negative, got ${x}`);
      }
      return `bm25(${name}, ${[...w, ...w.map((x) => x * stemWeight)].join(', ')})`;
    },
  };
}

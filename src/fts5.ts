import type { TextInput } from './analyzer';
import { createHighlighter, type Highlighter } from './highlight';
import {
  analyzerCache,
  checkIdentifier,
  codesOf,
  fingerprintOf,
  type IndexStatus,
  type Languages,
  type MatchOptions,
  META_TABLE,
  type PlannedTerm,
  plan,
  quote,
  type RankOptions,
  type RebuildOptions,
  type RebuildResult,
  rebuildRows,
  type RebuildSql,
  weightsOf,
  type SqlRunner,
  type SqlStatement,
  type SqlValue,
  sqlString,
  type TermSplit,
  toArray,
  toStored,
  type UpgradeResult,
  upgradeWith,
} from './search';

export {
  type IndexStatus,
  type Languages,
  type MatchOptions,
  META_TABLE,
  type PlannedTerm,
  quote,
  type RankOptions,
  type RebuildOptions,
  type RebuildResult,
  type SqlRunner,
  type SqlStatement,
  type SqlValue,
  stopKeys,
  type UpgradeResult,
} from './search';

/**
 * The FTS5 tokenizer for search tables. `categories 'L* N* Co M*'` keeps combining marks inside
 * words: without it, unicode61 splits Hindi, Nepali, Bengali, Telugu, Tamil and Thai words at
 * every vowel sign, and a stem would be indexed as several tokens. `remove_diacritics 2` folds
 * Latin accents.
 */
export const TOKENIZER = "unicode61 remove_diacritics 2 categories 'L* N* Co M*'";

/** Describes an FTS5 search table: see {@link defineSearchTable}. `C` is the text columns' names. */
export interface SearchTableOptions<C extends string = string> {
  /** The FTS5 table's name. Letters, digits and underscores. */
  name: string;
  /** The text columns, for example `['title', 'body']`. Each gets a stem column next to it. */
  columns: readonly C[];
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

/**
 * An FTS5 search table, from {@link defineSearchTable}: the SQL to create, fill, query and rank it,
 * and its fingerprint. `C` is the text columns' names.
 */
export interface SearchTable<C extends string = string> {
  /** The FTS5 table's name. */
  readonly name: string;
  /** The text columns, in order. */
  readonly columns: readonly C[];
  /** The stem column next to each text column, in the same order. */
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
  /**
   * SQL to drop the FTS5 table and delete its recorded fingerprint, when {@link SearchTable.status}
   * says `table`: run them in order, then the new {@link SearchTable.migrationSql}. Literal SQL with
   * no parameters, like the migration. The fingerprint table itself stays: other tables use it.
   */
  dropSql(): string[];
  /** SQL and parameters to record the current fingerprint, after (re)building the index. Runs nothing. */
  writeFingerprintSql(): SqlStatement;
  /** SQL and parameters to read the stored fingerprint: one row with a `value` column, or none. Runs nothing. */
  readFingerprintSql(): SqlStatement;
  /** What the stored fingerprint (from readFingerprintSql) means for the table: see {@link IndexStatus}. */
  status(stored: string | null | undefined): IndexStatus;
  /** True unless {@link SearchTable.status} is `current`. */
  isStale(stored: string | null | undefined): boolean;
  /**
   * Recomputes every row's stems from its text and recorded languages, in batches, then records
   * the fingerprint. Rows whose language isn't in `languages` throw. Goes on from where an
   * earlier call stopped, if one did: see {@link RebuildOptions}.
   */
  rebuildStems(runner: SqlRunner, options: RebuildOptions): Promise<RebuildResult>;
  /**
   * Brings the index up to date where it can, for example after an upgrade of this package: reads
   * the stored fingerprint and, if the status is `stems`, rebuilds the stems in place, only of the
   * rows in languages whose stems changed ({@link Language.outputVersion}) where it can tell. With
   * `table`, changes nothing: only a new table will do. Expects the tables to exist. On a large
   * table, `maxRows` spreads the work over several calls.
   */
  upgrade(runner: SqlRunner, options: RebuildOptions): Promise<UpgradeResult>;
  /** The stem column values for one row, in order, given the row's text values in column order. */
  stemValues(languages: Languages, values: readonly TextInput[]): string[];
  /**
   * `INSERT OR REPLACE INTO <name> (rowid, <columns>, <stem columns>, <language column>) VALUES (?, …)`,
   * which replaces the row if its rowid is there already, as on PostgreSQL and MySQL.
   */
  insertSql(): string;
  /** `DELETE FROM <name> WHERE rowid = ?`, with the rowid as its parameter. */
  deleteSql(): string;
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
   * const pieces = marks.snippet(row.body, undefined, { maxLength: 200 }); // [{ text, hit }, …]
   * ```
   */
  highlighter(query: TextInput, languages: Languages, options?: MatchOptions): Highlighter;
  /** `<name> MATCH ?`, for WHERE, with match()'s expression as its parameter. */
  matchSql(): string;
  /**
   * A `bm25(<name>, …)` expression with a weight for every column. Lower is better, so ORDER BY it
   * ascending; {@link SearchTable.orderBySql} adds the direction.
   */
  rank(options?: RankOptions<C>): string;
  /** rank() with its direction, for ORDER BY: `bm25(<name>, …) ASC`, best first. */
  orderBySql(options?: RankOptions<C>): string;
}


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
 *   const sql = `SELECT rowid FROM docs_fts WHERE ${docs.matchSql()} ORDER BY ${docs.orderBySql({ weights: { title: 5 } })} LIMIT 20`;
 *   const { results } = await db.prepare(sql).bind(match).all();
 * }
 * ```
 */
export function defineSearchTable<const C extends string>(options: SearchTableOptions<C>): SearchTable<C> {
  const { name, stemSuffix = '_stem', languageColumn = 'lang', tag = true, tokenizer = TOKENIZER } = options;
  if (!Array.isArray(options.columns)) throw new TypeError('columns must be an array of column names');
  // A copy, so changing the caller's array later changes nothing here.
  const columns: readonly C[] = Object.freeze([...options.columns]);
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

  const recorded = fingerprintOf({ tag }, { tokenizer, columns, stemColumns, languageColumn });
  const { fingerprint, status } = recorded;
  const analyzerFor = analyzerCache(tag);
  const exactSet = `{${columns.join(' ')}}`;
  const stemSet = `{${stemColumns.join(' ')}}`;

  const stemValues = (languages: Languages, values: readonly TextInput[]) => {
    if (values.length !== columns.length) throw new RangeError(`Expected ${columns.length} values, got ${values.length}`);
    const list = toArray(languages).map(analyzerFor);
    return values.map((v) => list.map((a) => a.analyzeText(v)).filter(Boolean).join(' '));
  };

  const createSql = () => [
    `CREATE TABLE IF NOT EXISTS ${META_TABLE} (name TEXT PRIMARY KEY, value TEXT NOT NULL)`,
    `CREATE VIRTUAL TABLE IF NOT EXISTS ${name} USING fts5(${[...columns, ...stemColumns].join(', ')}, ${languageColumn} UNINDEXED, tokenize = "${tokenizer}")`,
  ];
  const readFingerprintSql = () => ({ sql: `SELECT value FROM ${META_TABLE} WHERE name = ?`, params: [name] });
  const writeFingerprintSql = () => ({
    sql: `INSERT INTO ${META_TABLE} (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value`,
    params: [name, fingerprint],
  });

  const rank = ({ weights, stemWeight = 4 }: RankOptions<C> = {}) => {
    const w = weightsOf(columns, weights ?? {});
    for (const x of [...w, stemWeight]) {
      if (!Number.isFinite(x) || x < 0) throw new RangeError(`Weights must be finite and not negative, got ${x}`);
    }
    const all = [...w, ...w.map((x) => x * stemWeight)];
    if (!all.every(Number.isFinite)) throw new RangeError('Weights times stemWeight must be finite');
    return `bm25(${name}, ${all.join(', ')})`;
  };

  const select = `SELECT rowid AS id, ${[...columns, languageColumn].join(', ')} FROM ${name}`;
  const rebuildSql: RebuildSql = {
    name,
    columns,
    languageColumn,
    first: `${select} ORDER BY rowid LIMIT ?`,
    next: `${select} WHERE rowid > ? ORDER BY rowid LIMIT ?`,
    // Some clients cut text at a NUL when they read it, so it can't be compared: such a row is always updated.
    update: `UPDATE ${name} SET ${stemColumns.map((c) => `${c} = ?`).join(', ')} WHERE rowid = ?${[languageColumn, ...columns]
      .map((c) => ` AND (${c} IS ? OR instr(${c}, char(0)))`)
      .join('')}`,
    values: stemValues,
    readFingerprintSql,
    writeFingerprintSql,
    fingerprint: recorded,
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
    // The fingerprint goes too, so the new table's migration records its own (a fingerprint left
    // behind would be kept by the migration, and report the new table as needing a rebuild).
    dropSql: () => [`DROP TABLE IF EXISTS ${name}`, createSql()[0] as string, `DELETE FROM ${META_TABLE} WHERE name = ${sqlString(name)}`],
    writeFingerprintSql,
    readFingerprintSql,
    status,
    isStale: (stored) => status(stored) !== 'current',
    rebuildStems: (runner, rebuildOptions) => rebuildRows(runner, rebuildSql, rebuildOptions),
    upgrade: (runner, rebuildOptions) => upgradeWith(runner, rebuildSql, rebuildOptions),
    stemValues,
    insertSql: () =>
      `INSERT OR REPLACE INTO ${name} (rowid, ${allColumns.join(', ')}) VALUES (?${', ?'.repeat(allColumns.length)})`,
    deleteSql: () => `DELETE FROM ${name} WHERE rowid = ?`,
    insertParams: (rowid, languages, values) => [rowid, ...values.map(toStored), ...stemValues(languages, values), codesOf(languages)],
    match: (query, languages, matchOptions = {}) => {
      const { groups, excluded } = plan(query, toArray(languages).map(analyzerFor), tag, matchOptions);
      const any = matchOptions.mode === 'any';
      // The words of a split are found in their order for a phrase or an exclusion, and otherwise as
      // the mode says, like words with spaces between them.
      const splitMatch = ({ stems, prefix }: TermSplit, inOrder: boolean) => {
        if (inOrder) return [`${quote(stems.join(' '))}${prefix ? '*' : ''}`];
        const each = [...new Set(stems.map((s, i) => `${quote(s)}${prefix && i === stems.length - 1 ? '*' : ''}`))];
        return any || each.length === 1 ? each : [`(${each.join(' AND ')})`];
      };
      const term = (t: PlannedTerm, isExcluded = false): string => {
        if (t.parts) return `(${t.parts.map((p) => term(p, isExcluded)).join(' AND ')})`;
        const exact = `${exactSet} : ${quote(t.words.join(' '))}${t.prefix ? '*' : ''}`;
        const stems = [...new Set([...t.stems.map(quote), ...t.splits.flatMap((s) => splitMatch(s, t.phrase || isExcluded))])];
        return stems.length ? `(${exact} OR ${stemSet} : (${stems.join(' OR ')}))` : `(${exact})`;
      };
      const group = (g: readonly PlannedTerm[]) => (g.length === 1 ? term(g[0] as PlannedTerm) : `(${g.map((t) => term(t)).join(' OR ')})`);
      if (!groups.length) return null;
      const positive = groups.map(group).join(any ? ' OR ' : ' AND ');
      if (!excluded.length) return positive;
      // FTS5's NOT needs something on its left: a query of exclusions alone returned null above.
      return `(${positive}) NOT (${excluded.map((t) => term(t, true)).join(' OR ')})`;
    },
    highlighter: (query, languages, matchOptions = {}) => {
      const analyzersFor = (l: Languages) => toArray(l).map(analyzerFor);
      const queryAnalyzers = analyzersFor(languages);
      const terms = plan(query, queryAnalyzers, tag, matchOptions).groups.flatMap((g) => g.flatMap((t) => t.parts ?? [t]));
      return createHighlighter(terms, queryAnalyzers, analyzersFor);
    },
    matchSql: () => `${name} MATCH ?`,
    rank,
    orderBySql: (rankOptions) => `${rank(rankOptions)} ASC`,
  };
}

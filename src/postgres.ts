/**
 * PostgreSQL: the same words, stems and queries as the FTS5 table, in a tsvector column. The package
 * writes the tsvector and the tsquery itself, so PostgreSQL's parser and its database locale play no
 * part: words are split and folded as FTS5 splits and folds them, in every language.
 * @module
 */
import type { TextInput } from './analyzer';
import { createHighlighter, type Highlighter, key, tokensOf } from './highlight';
import type { Language } from './language';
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
  type UpgradeResult,
  upgradeWith,
} from './search';

/** Describes a PostgreSQL search table: see {@link definePostgresTable}. `C` is the text columns' names. */
export interface PostgresTableOptions<C extends string = string> {
  /** The table's name. Letters, digits and underscores; PostgreSQL folds it to lower case. */
  name: string;
  /** The text columns, for example `['title', 'body']`. */
  columns: readonly C[];
  /** The key column's name. Default `id`. */
  idColumn?: string;
  /** The key column's type. Default `bigint`; `uuid`, `text` and `integer` work too. */
  idType?: string;
  /** The column that records each row's language codes, for {@link PostgresTable.rebuildStems}. Default `lang`. */
  languageColumn?: string;
  /** The tsvector column with the words and stems of every column. Default `search`. */
  searchColumn?: string;
  /** Tag stems with their language code. Default true; see {@link AnalyzerOptions.tag}. */
  tag?: boolean;
}

/** How the PostgreSQL table ranks rows: see {@link PostgresTable.rank}. */
export interface PostgresRankOptions<C extends string = string> extends RankOptions<C> {
  /** The parameter that holds the match() query, such as `$2`. Default `$1`. */
  queryParam?: string;
  /** ts_rank's normalization: a bit mask (see PostgreSQL's documentation). Default 0. */
  normalization?: number;
}

/**
 * A client whose `query(sql, params)` returns `{ rows }`: node-postgres (`pg`, a Client or a Pool)
 * and PGlite.
 */
export interface PostgresClientLike {
  /** Runs a statement with `$1` parameters and gives its rows. */
  query(sql: string, params?: unknown[]): Promise<{ rows: readonly Record<string, unknown>[] }>;
}

/**
 * A PostgreSQL search table, from {@link definePostgresTable}: the SQL to create, fill, query and
 * rank it, and its fingerprint. `C` is the text columns' names.
 */
export interface PostgresTable<C extends string = string> {
  /** The table's name. */
  readonly name: string;
  /** The text columns, in order. */
  readonly columns: readonly C[];
  /** The key column. */
  readonly idColumn: string;
  /** The column with each row's language codes. */
  readonly languageColumn: string;
  /** The tsvector column with the words and stems of every column. */
  readonly searchColumn: string;
  /**
   * What the stored index depends on: the analyzer version, the tag option, the form of the
   * tsvector and the columns. See {@link PostgresTable.status}.
   */
  readonly fingerprint: string;
  /** SQL to create the meta table, the table and its GIN index (if they don't exist). Run each in order. */
  createSql(): string[];
  /**
   * The statements of a migration that creates the table: createSql() and the fingerprint, as
   * literal SQL with no parameters. A fingerprint already recorded is kept.
   */
  migrationSql(): string[];
  /**
   * SQL to drop the table and delete its recorded fingerprint, when {@link PostgresTable.status} says
   * `table`: run them in order, then the new {@link PostgresTable.migrationSql}. Literal SQL with no
   * parameters, like the migration. The fingerprint table itself stays: other tables use it.
   */
  dropSql(): string[];
  /** SQL and parameters to record the current fingerprint, after (re)building the index. Runs nothing. */
  writeFingerprintSql(): SqlStatement;
  /** SQL and parameters to read the stored fingerprint: one row with a `value` column, or none. Runs nothing. */
  readFingerprintSql(): SqlStatement;
  /** What the stored fingerprint means for the table, as for the FTS5 table: see {@link IndexStatus}. */
  status(stored: string | null | undefined): IndexStatus;
  /** True unless {@link PostgresTable.status} is `current`. */
  isStale(stored: string | null | undefined): boolean;
  /**
   * Recomputes every row's tsvector from its text and recorded languages, in batches, then records
   * the fingerprint. Rows whose language isn't in `languages` throw. Goes on from where an
   * earlier call stopped, if one did: see {@link RebuildOptions}.
   */
  rebuildStems(runner: SqlRunner, options: RebuildOptions): Promise<RebuildResult>;
  /** Reads the stored fingerprint and, if the status is `stems`, rebuilds in place the tsvectors that need it: see {@link SearchTable.upgrade}. */
  upgrade(runner: SqlRunner, options: RebuildOptions): Promise<UpgradeResult>;
  /** The tsvector for one row, as text for a `::tsvector` parameter, given its text values in column order. */
  searchVector(languages: Languages, values: readonly TextInput[]): string;
  /**
   * `INSERT INTO <name> (<id>, <columns>, <language column>, <search column>) VALUES ($1, …)`, which
   * replaces the row if its id is there already.
   */
  insertSql(): string;
  /** `DELETE FROM <name> WHERE <id> = $1`, with the id as its parameter. */
  deleteSql(): string;
  /**
   * The parameters for insertSql: the id, the text values (as NFC, without NUL characters, which
   * PostgreSQL's text can't hold), the language codes and the tsvector.
   */
  insertParams(id: string | number | bigint, languages: Languages, values: readonly TextInput[]): SqlValue[];
  /**
   * A tsquery, as text, for a search box query, or null when it has no words to look for (don't run
   * the query then). Use it as `WHERE <search column> @@ $1::tsquery`. It finds the rows the FTS5
   * table's match() finds, with the same options.
   */
  match(query: TextInput, languages: Languages, options?: MatchOptions): string | null;
  /** Marks what {@link PostgresTable.match} matched in a row's text, as the FTS5 table's highlighter does. */
  highlighter(query: TextInput, languages: Languages, options?: MatchOptions): Highlighter;
  /** `<search column> @@ $1::tsquery`, for WHERE, with match()'s tsquery in the parameter `queryParam` (default `$1`). */
  matchSql(options?: { queryParam?: string }): string;
  /**
   * A `ts_rank(…)` expression: highest is best, so ORDER BY it descending; {@link PostgresTable.orderBySql}
   * adds the direction. PostgreSQL ranks the columns after the first together, so give them one weight.
   */
  rank(options?: PostgresRankOptions<C>): string;
  /** rank() with its direction, for ORDER BY: `ts_rank(…) DESC`, best first. */
  orderBySql(options?: PostgresRankOptions<C>): string;
}

/** The labels: the first column's words, the other columns' words, the first column's stems, the others' stems. */
const EXACT = ['A', 'B'] as const;
const STEMS = ['C', 'D'] as const;
/** PostgreSQL's limits: a position, positions kept per lexeme, a lexeme's bytes, and the lexemes and positions together. */
const MAX_POSITION = 16383;
const MAX_POSITIONS = 256;
const MAX_LEXEME = 2047;
const MAX_SIZE = 1048575;
/** Bumped when the tsvector's form changes: a rebuild in place brings the rows up to date. */
const VECTOR_FORM = 2; // 2: letters folded exactly as FTS5 folds them (foldToken), Greek final sigma among them

const ID_TYPE = /^[A-Za-z][A-Za-z0-9_ ]*(\(\d+\))?$/;
const PARAMETER = /^\$[1-9][0-9]*$/;
/** A string's length in UTF-8. A lone surrogate is sent as U+FFFD, three bytes. */
const utf8Length = (text: string) => {
  let n = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0) as number;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
};
/** A lexeme in tsvector or tsquery input: in single quotes, with quotes and backslashes doubled. */
const lexeme = (text: string) => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`;
/** Text as stored: NFC, without NUL. */
const stored = (value: TextInput) => (typeof value === 'string' ? value.normalize('NFC').replaceAll('\u0000', '') : (value ?? null));

/**
 * Describes a PostgreSQL search table: the text, each row's language codes and a tsvector with the
 * text's words (as FTS5 folds them) and stems, and gives the SQL to create, fill and query it. It
 * runs no SQL itself, except through a runner to rebuild.
 *
 * ```ts
 * const docs = definePostgresTable({ name: 'docs_search', columns: ['title', 'body'] });
 * for (const sql of docs.createSql()) await client.query(sql);
 * await client.query(docs.insertSql(), docs.insertParams(id, spanish, [title, body]));
 * const query = docs.match(userInput, spanish);
 * if (query) {
 *   const sql = `SELECT id, title FROM docs_search WHERE ${docs.matchSql()} ORDER BY ${docs.orderBySql()} LIMIT 20`;
 *   const { rows } = await client.query(sql, [query]);
 * }
 * ```
 */
export function definePostgresTable<const C extends string>(options: PostgresTableOptions<C>): PostgresTable<C> {
  const { name, idColumn = 'id', idType = 'bigint', languageColumn = 'lang', searchColumn = 'search', tag = true } = options;
  if (!Array.isArray(options.columns)) throw new TypeError('columns must be an array of column names');
  // A copy, so changing the caller's array later changes nothing here.
  const columns: readonly C[] = Object.freeze([...options.columns]);
  // Names up to 0.1.0-alpha.7, which JavaScript would otherwise ignore for the defaults.
  if ('vectorColumn' in options) throw new TypeError('The vectorColumn option is now searchColumn');
  checkIdentifier('Table name', name);
  if (!columns.length) throw new RangeError('A search table needs at least one column');
  for (const c of columns) checkIdentifier('Column name', c);
  checkIdentifier('Id column name', idColumn);
  checkIdentifier('Language column name', languageColumn);
  checkIdentifier('Search column name', searchColumn);
  if (!ID_TYPE.test(idType)) throw new RangeError(`idType must be a type name such as bigint or uuid, got "${idType}"`);
  const allColumns = [idColumn, ...columns, languageColumn, searchColumn];
  if (new Set(allColumns.map((c) => c.toLowerCase())).size !== allColumns.length) {
    throw new RangeError('Column names must be unique (PostgreSQL folds them to lower case)');
  }

  const recorded = fingerprintOf(
    { tag, vector: VECTOR_FORM },
    // The key stays vectorColumn, the option's old name: renaming it would ask every table for a new one.
    { engine: 'postgresql', columns, idColumn, languageColumn, vectorColumn: searchColumn },
  );
  const { fingerprint, status } = recorded;
  const analyzerFor = analyzerCache(tag);

  const searchVector = (languages: Languages, values: readonly TextInput[]) => {
    if (values.length !== columns.length) throw new RangeError(`Expected ${columns.length} values, got ${values.length}`);
    const analyzers = toArray(languages).map(analyzerFor);
    const positions = new Map<string, string[]>();
    let bytes = 0;
    let position = 0;
    const add = (text: string, label: string) => {
      position++;
      const list = positions.get(text);
      if (list && list.length >= MAX_POSITIONS) return;
      const length = list ? 0 : utf8Length(text);
      // Too long to be a lexeme: PostgreSQL would refuse the row.
      if (!list && (!length || length > MAX_LEXEME)) return;
      // What the lexeme and its positions take in the tsvector: its bytes, aligned to two, a count
      // of positions and each position, two bytes apiece. Past the limit, PostgreSQL refuses the row.
      const size = list ? 2 : ((length + 1) & ~1) + 4;
      if (bytes + size > MAX_SIZE) return;
      bytes += size;
      const entry = `${Math.min(position, MAX_POSITION)}${label}`;
      if (list) list.push(entry);
      else positions.set(text, [entry]);
    };
    // A position left empty after each column, so no phrase runs from one column into the next.
    values.forEach((v, i) => {
      for (const t of tokensOf(stored(v) ?? '')) add(t.key, EXACT[i ? 1 : 0]);
      position++;
    });
    values.forEach((v, i) => {
      for (const a of analyzers) for (const s of a.analyzeText(v).split(' ')) if (s) add(key(s), STEMS[i ? 1 : 0]);
      position++;
    });
    return [...positions].map(([text, list]) => `${lexeme(text)}:${list.join(',')}`).join(' ');
  };

  const createSql = () => [
    `CREATE TABLE IF NOT EXISTS ${META_TABLE} (name TEXT PRIMARY KEY, value TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ${name} (${idColumn} ${idType} PRIMARY KEY, ${columns.map((c) => `${c} TEXT`).join(', ')}, ${languageColumn} TEXT, ${searchColumn} TSVECTOR NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS ${name}_${searchColumn}_idx ON ${name} USING GIN (${searchColumn})`,
  ];
  const readFingerprintSql = () => ({ sql: `SELECT value FROM ${META_TABLE} WHERE name = $1`, params: [name] });
  const writeFingerprintSql = () => ({
    sql: `INSERT INTO ${META_TABLE} (name, value) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value`,
    params: [name, fingerprint],
  });

  const select = `SELECT ${idColumn} AS id, ${[...columns, languageColumn].join(', ')} FROM ${name}`;
  const rebuildSql: RebuildSql = {
    name,
    columns,
    languageColumn,
    first: `${select} ORDER BY ${idColumn} LIMIT $1`,
    next: `${select} WHERE ${idColumn} > $1 ORDER BY ${idColumn} LIMIT $2`,
    // COLLATE "C": a collation can hold two different texts equal.
    update: `UPDATE ${name} SET ${searchColumn} = $1::tsvector WHERE ${idColumn} = $2${[languageColumn, ...columns]
      .map((c, i) => ` AND ${c} COLLATE "C" IS NOT DISTINCT FROM $${i + 3}`)
      .join('')}`,
    values: (languages: readonly Language[], text: readonly (string | null)[]) => [searchVector(languages, text)],
    readFingerprintSql,
    writeFingerprintSql,
    fingerprint: recorded,
  };

  const rank = (rankOptions: PostgresRankOptions<C> = {}) => {
    if ('query' in rankOptions) throw new TypeError('The query option of rank() is now queryParam');
    const { queryParam = '$1', weights, stemWeight = 4, normalization = 0 } = rankOptions;
    if (!Number.isInteger(normalization) || normalization < 0 || normalization > 63) {
      throw new RangeError(`normalization must be an integer from 0 to 63, got ${normalization}`);
    }
    const w = weightsOf(columns, weights ?? {});
    for (const x of [...w, stemWeight]) {
      if (!Number.isFinite(x) || x < 0) throw new RangeError(`Weights must be finite and not negative, got ${x}`);
    }
    // Four labels: the first column, and the others together.
    const rest = w.slice(1);
    if (rest.some((x) => x !== rest[0])) {
      throw new RangeError('PostgreSQL ranks the columns after the first together: give them the same weight');
    }
    const a = w[0] as number;
    const b = rest[0] ?? a;
    // ts_rank takes weights from 0 to 1, in the order D, C, B, A; only their ratios matter.
    const raw = [b * stemWeight, a * stemWeight, b, a];
    if (!raw.every(Number.isFinite)) throw new RangeError('Weights times stemWeight must be finite');
    const top = Math.max(...raw);
    const scaled = raw.map((x) => (top ? x / top : 0));
    return `ts_rank('{${scaled.join(',')}}', ${searchColumn}, ${parameter(queryParam)}::tsquery, ${normalization})`;
  };

  const written = [...columns, languageColumn, searchColumn];
  return {
    name,
    columns,
    idColumn,
    languageColumn,
    searchColumn,
    fingerprint,
    createSql,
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
    isStale: (s) => status(s) !== 'current',
    rebuildStems: (runner, rebuildOptions) => rebuildRows(runner, rebuildSql, rebuildOptions),
    upgrade: (runner, rebuildOptions) => upgradeWith(runner, rebuildSql, rebuildOptions),
    searchVector,
    insertSql: () =>
      `INSERT INTO ${name} (${[idColumn, ...written].join(', ')}) VALUES ($1, ${columns.map((_, i) => `$${i + 2}`).join(', ')}, $${columns.length + 2}, $${columns.length + 3}::tsvector) ` +
      `ON CONFLICT (${idColumn}) DO UPDATE SET ${written.map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`,
    insertParams: (id, languages, values) => [id, ...values.map(stored), codesOf(languages), searchVector(languages, values)],
    deleteSql: () => `DELETE FROM ${name} WHERE ${idColumn} = $1`,
    match: (query, languages, matchOptions = {}) => {
      const { groups, excluded } = plan(query, toArray(languages).map(analyzerFor), tag, matchOptions);
      const any = matchOptions.mode === 'any';
      // FTS5 folds case and accents in every column, the stems' too.
      const one = (text: string, labels: string, prefix: boolean) => `${lexeme(key(text))}:${prefix ? '*' : ''}${labels}`;
      const inOrder = (parts: readonly string[]) => (parts.length === 1 ? (parts[0] as string) : `(${parts.join(' <-> ')})`);
      // As FTS5 does for the stem columns: in order for a phrase or an exclusion, else as the mode says.
      const splitMatch = ({ stems, prefix }: TermSplit, ordered: boolean) => {
        const last = stems.length - 1;
        if (ordered) return [inOrder(stems.map((s, i) => one(s, 'CD', prefix && i === last)))];
        const each = [...new Set(stems.map((s, i) => one(s, 'CD', prefix && i === last)))];
        return any || each.length === 1 ? each : [`(${each.join(' & ')})`];
      };
      // Null when the term can match nothing: its words fold to nothing, and it has no stems.
      const term = (t: PlannedTerm, isExcluded = false): string | null => {
        if (t.parts) {
          const parts = t.parts.map((p) => term(p, isExcluded));
          return parts.includes(null) ? null : `(${parts.join(' & ')})`;
        }
        const keys = tokensOf(t.words.join(' '))
          .map((k) => k.key)
          .filter(Boolean);
        const exact = keys.length ? [inOrder(keys.map((k, i) => one(k, 'AB', t.prefix && i === keys.length - 1)))] : [];
        const stems = t.stems.map((s) => one(s, 'CD', false));
        const alternatives = [...new Set([...exact, ...stems, ...t.splits.flatMap((s) => splitMatch(s, t.phrase || isExcluded))])];
        if (!alternatives.length) return null;
        return alternatives.length === 1 ? (alternatives[0] as string) : `(${alternatives.join(' | ')})`;
      };
      const group = (g: readonly PlannedTerm[]) => {
        const terms = g.map((t) => term(t)).filter((t) => t !== null);
        return terms.length ? (terms.length === 1 ? (terms[0] as string) : `(${terms.join(' | ')})`) : null;
      };
      const built = groups.map(group);
      // In `all` mode, a group that can match nothing means no row can match.
      if (!any && built.includes(null)) return null;
      const positive = built.filter((g) => g !== null);
      if (!positive.length) return null;
      const joined = positive.join(any ? ' | ' : ' & ');
      const excludedTerms = excluded.map((t) => term(t, true)).filter((t) => t !== null);
      if (!excludedTerms.length) return joined;
      return `(${joined}) & !(${excludedTerms.join(' | ')})`;
    },
    highlighter: (query, languages, matchOptions = {}) => {
      const analyzersFor = (l: Languages) => toArray(l).map(analyzerFor);
      const queryAnalyzers = analyzersFor(languages);
      const terms = plan(query, queryAnalyzers, tag, matchOptions).groups.flatMap((g) => g.flatMap((t) => t.parts ?? [t]));
      return createHighlighter(terms, queryAnalyzers, analyzersFor);
    },
    matchSql: ({ queryParam = '$1' } = {}) => `${searchColumn} @@ ${parameter(queryParam)}::tsquery`,
    rank,
    orderBySql: (rankOptions) => `${rank(rankOptions)} DESC`,
  };
}

/** Throws unless it's a numbered parameter, such as $1. */
const parameter = (queryParam: string) => {
  if (!PARAMETER.test(queryParam)) throw new RangeError(`queryParam must be a parameter such as $1, got "${queryParam}"`);
  return queryParam;
};

/** A runner for {@link PostgresTable.rebuildStems} and upgrade over node-postgres or PGlite. */
export function postgresRunner(client: PostgresClientLike): SqlRunner {
  return {
    all: async (sql, params) => (await client.query(sql, [...params])).rows,
    run: (sql, params) => client.query(sql, [...params]),
  };
}

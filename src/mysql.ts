/**
 * MySQL and MariaDB: the same words, stems and queries as the FTS5 table, in a FULLTEXT-indexed text
 * column. The package writes that text and the boolean mode query itself, in tokens InnoDB's parser
 * keeps whole, so words are split and folded as FTS5 splits and folds them, in every language.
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

/** Describes a MySQL or MariaDB search table: see {@link defineMysqlTable}. `C` is the text columns' names. */
export interface MysqlTableOptions<C extends string = string> {
  /** The table's name. Letters, digits and underscores. */
  name: string;
  /** The text columns, for example `['title', 'body']`. */
  columns: readonly C[];
  /** The key column's name. Default `id`. */
  idColumn?: string;
  /** The key column's type. Default `BIGINT`; `VARCHAR(64)`, `CHAR(36)` and `INT` work too. */
  idType?: string;
  /** The column that records each row's language codes, for {@link MysqlTable.rebuildStems}. Default `lang`. */
  languageColumn?: string;
  /** The FULLTEXT-indexed column with the words and stems of every column. Default `search`. */
  searchColumn?: string;
  /** Tag stems with their language code. Default true; see {@link AnalyzerOptions.tag}. */
  tag?: boolean;
  /**
   * How many times each column's words and stems are written into the search text, for ranking:
   * InnoDB has no column weights, and a word written 5 times counts 5 times. Whole numbers from 1
   * to 20; a column not given is 1. Changing them rebuilds the search text in place, as {@link MysqlTable.upgrade} does.
   */
  weights?: Readonly<Partial<Record<C, number>>>;
}

/**
 * A client whose `query(sql, params)` returns `[rows, fields]`, as mysql2's promise API does (a
 * connection or a pool), or the rows alone.
 */
export interface MysqlClientLike {
  /** Runs a statement with `?` parameters: mysql2 gives `[rows, fields]`, other clients may give the rows. */
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/**
 * A MySQL or MariaDB search table, from {@link defineMysqlTable}: the SQL to create, fill, query and
 * rank it, and its fingerprint. `C` is the text columns' names.
 */
export interface MysqlTable<C extends string = string> {
  /** The table's name. */
  readonly name: string;
  /** The text columns, in order. */
  readonly columns: readonly C[];
  /** The key column. */
  readonly idColumn: string;
  /** The column with each row's language codes. */
  readonly languageColumn: string;
  /** The FULLTEXT-indexed column with the words and stems of every column. */
  readonly searchColumn: string;
  /**
   * What the stored index depends on: the analyzer version, the tag option, the form of the search
   * text and the columns. See {@link MysqlTable.status}.
   */
  readonly fingerprint: string;
  /** SQL to create the meta table and the table, with its FULLTEXT index (if they don't exist). Run each in order. */
  createSql(): string[];
  /**
   * The statements of a migration that creates the table: createSql() and the fingerprint, as
   * literal SQL with no parameters. A fingerprint already recorded is kept.
   */
  migrationSql(): string[];
  /**
   * SQL to drop the table and delete its recorded fingerprint, when {@link MysqlTable.status} says
   * `table`: run them in order, then the new {@link MysqlTable.migrationSql}. Literal SQL with no
   * parameters, like the migration. The fingerprint table itself stays: other tables use it.
   */
  dropSql(): string[];
  /** SQL and parameters to record the current fingerprint, after (re)building the index. Runs nothing. */
  writeFingerprintSql(): SqlStatement;
  /** SQL and parameters to read the stored fingerprint: one row with a `value` column, or none. Runs nothing. */
  readFingerprintSql(): SqlStatement;
  /** What the stored fingerprint means for the table, as for the FTS5 table: see {@link IndexStatus}. */
  status(stored: string | null | undefined): IndexStatus;
  /** True unless {@link MysqlTable.status} is `current`. */
  isStale(stored: string | null | undefined): boolean;
  /**
   * Recomputes every row's search text from its text and recorded languages, in batches, then
   * records the fingerprint. Rows whose language isn't in `languages` throw. Goes on from where an
   * earlier call stopped, if one did: see {@link RebuildOptions}.
   */
  rebuildStems(runner: SqlRunner, options: RebuildOptions): Promise<RebuildResult>;
  /** Reads the stored fingerprint and, if the status is `stems`, rebuilds in place the search text that needs it: see {@link SearchTable.upgrade}. */
  upgrade(runner: SqlRunner, options: RebuildOptions): Promise<UpgradeResult>;
  /** The search text for one row, given its text values in column order. */
  searchText(languages: Languages, values: readonly TextInput[]): string;
  /**
   * `REPLACE INTO <name> (<id>, <columns>, <language column>, <search column>) VALUES (?, …)`, which
   * replaces the row if its id is there already.
   */
  insertSql(): string;
  /** `DELETE FROM <name> WHERE <id> = ?`, with the id as its parameter. */
  deleteSql(): string;
  /** The parameters for insertSql: the id, the text values (as NFC), the language codes and the search text. */
  insertParams(id: string | number | bigint, languages: Languages, values: readonly TextInput[]): SqlValue[];
  /**
   * A boolean mode query for a search box query, or null when it has no words to look for (don't run
   * the query then). Use it as the parameter of {@link MysqlTable.matchSql}. It finds the rows the
   * FTS5 table's match() finds, with the same options, except as the README says for a phrase that
   * ends in a prefix.
   */
  match(query: TextInput, languages: Languages, options?: MatchOptions): string | null;
  /** `MATCH(<search column>) AGAINST(? IN BOOLEAN MODE)`, for WHERE, with match()'s query as its parameter. */
  matchSql(): string;
  /** Marks what {@link MysqlTable.match} matched in a row's text, as the FTS5 table's highlighter does. */
  highlighter(query: TextInput, languages: Languages, options?: MatchOptions): Highlighter;
  /**
   * InnoDB's relevance, highest best: the same expression as matchSql(), so it takes match()'s query
   * as a parameter again (MySQL computes it once). Columns are weighted by the table's `weights`
   * option. {@link MysqlTable.orderBySql} adds the direction.
   */
  rank(): string;
  /** rank() with its direction, for ORDER BY: `MATCH(…) AGAINST(? IN BOOLEAN MODE) DESC`, best first. */
  orderBySql(): string;
}

/**
 * Each token starts with a label: a digit, so no token is one of InnoDB's stop words or a word
 * shorter than its minimum, and a letter, so a word and a stem that are spelled alike stay apart.
 */
const WORD = '0w';
const STEM = '0s';
/** Between columns: too short for InnoDB to index, but a word, so no phrase runs from one column into the next. */
const GAP = '0x';
/** InnoDB's default innodb_ft_max_token_size, in characters: a longer token isn't indexed. */
const MAX_TOKEN = 84;
/** Bumped when the search text's form changes: a rebuild in place brings the rows up to date. */
const TEXT_FORM = 2; // 2: letters folded exactly as FTS5 folds them (foldToken), Greek final sigma among them

/**
 * The code points past ASCII that InnoDB's parser keeps inside a word in utf8mb4, measured over the
 * whole Basic Multilingual Plane on MySQL 8.4 and MariaDB 11.4 (the same on both): its own tables of
 * letters, which are older than JavaScript's. Each range is the gap after the one before (from
 * U+007F), in base 36, then "-" and its length less one. Every other code point, ASCII but letters
 * and digits, and all past U+FFFF, is written as "_" and four base-36 digits, so what InnoDB indexes
 * doesn't depend on the Unicode version of the JavaScript runtime. test/mysql.test.ts checks this
 * list against the server.
 */
const KEPT =
  '16 7-1 1 3-1 1-2 1-m 1-u 1-cp 4-b e-4 9 h-33 a-3 8 1-2 1 1-j 1-17 1-11 1-3u 1-3 1-3v t-11 2 7-12 9-18 1 1-1 1-1 1 8-q 5-2 t-5 b-p 5-u 1-9 4-2t 1-7 1-a 1-i 2 g-1m 2-w i-1d e-1h 4 7a-1k 2-h 2-4 3-b 2-9 b-4 1-2 1-7 2-1 2-l 1-6 1 3-3 2-8 2-1 2-3 8 4-1 1-4 2-b 2-5 7-2 1-5 4-1 2-l 1-6 1-1 1-1 1-1 2 1-4 4-1 2-2 b-3 1 7-e c-2 1-8 1-2 1-l 1-6 1-1 1-4 2-9 1-2 1-2 2 f-3 2-9 h-2 1-7 2-1 2-l 1-6 1-1 1-4 2-7 3-1 2-2 8-1 4-1 1-2 4-9 1 g-1 1-5 3-2 1-3 3-1 1 1-1 3-1 3-2 3-b 4-4 3-2 1-3 9 e-c e-2 1-7 1-2 1-m 1-9 1-4 4-6 1-2 1-3 7-1 9-1 4-9 i-1 1-7 1-2 1-m 1-9 1-4 2-8 1-2 1-3 7-1 7 1-3 2-9 i-1 1-7 1-2 1-m 1-f 4-5 2-2 1-3 9 8-1 4-9 i-1 1-h 3-n 1-8 1 2-6 3 4-5 1 1-7 i-1 d-1l 5-e 1-9 13-1 1 2-1 1 2 6-3 1-6 1-2 1 1 2-1 1-c 1-2 2-4 1 1-5 2-9 2-1 y n-1 6-j 1 1 1 4-9 1-x 6-j 1-5 4-7 1-z 9 1l-x 1-4 1-1 1-6 3-3 6-9 6-9 1y-11 a-16 1 3-2h 5-1v 5-29 6-20 1-3 2-6 1 1-3 2-14 1-3 2-w 1-3 2-6 1 1-3 2-e 1-1k 1-3 2-1u 4 9-j 3-f g-2c c-h7 2-7 a-p 5-22 3-2 f-c 1-6 b-k b-j c-c 1-2 1-1 c-1f 2-t 3 4-1 2-9 6-9 h-2 2-9 6-2f 8-15 2e-s 3-b 4-b a-13 2-4 b-15 6-p 6-9 12-r 6c-23 4-9 h-8 b0-5m 1f-4d 4-2h 6-l 2-5 2-11 2-5 2-7 1 1 1 1-u 2-1g 1-6 1 3-2 1-6 3-3 2-5 4-c 5-2 1-6 37-1 2-5 5-a 6-4 1n-v i 4 2-9 1 3-4 6 1 1 1-3 1-a 2-3 5-4 4 4-1d kb-1n 26-l hi-t vg-1a 1-1a 1-c 7-3 8-2s o 2-11 a-1h 9 g-m 9-6 1-6 1-6 1-6 1-6 1-6 1-6 1-6 fa-2 p-e 1-4 2-4 4-2d 2-1 2-2 1-2h 1-3 5-13 4-2l 3-3 a-n 1k-f w-9 13-e w-9 13-e 8w-52t 22-g4l l 1w-wc i2-3 6d-13 o-1f p8-8mb 6l8-8d 2-1m 5-2x 12-6 c-4 5-b 1-c 1-4 1 1-1 1-1 1-2z x-a2 i-1r 2-1h 14-b 4-f g-3 24-4 1-3q j-9 7-p 6-p b-2g 3-5 2-5 2-5 2-2';
let kept: Uint8Array | undefined;
const ASCII_KEPT = /^[0-9A-Za-z]$/;
const isSeparator = (cp: number) => {
  if (cp < 0x80) return !ASCII_KEPT.test(String.fromCharCode(cp));
  if (cp > 0xffff) return true;
  if (!kept) {
    const table = new Uint8Array(0x10000);
    let last = 0x7f;
    for (const range of KEPT.split(' ')) {
      const [gap, extra] = range.split('-');
      const from = last + 1 + Number.parseInt(gap as string, 36);
      last = from + (extra ? Number.parseInt(extra, 36) : 0);
      table.fill(1, from, last + 1);
    }
    kept = table;
  }
  return kept[cp] !== 1;
};
/** A token as InnoDB indexes it: the label, then the text, with each code point InnoDB would split on written out. */
const token = (label: string, text: string) => {
  let out = label;
  for (const ch of text) {
    const cp = ch.codePointAt(0) as number;
    out += isSeparator(cp) ? `_${cp.toString(36).padStart(4, '0')}` : ch;
  }
  // Every character is in the BMP now, so the length counts characters, as InnoDB does.
  return out.length > MAX_TOKEN ? null : out;
};

const ID_TYPE = /^[A-Za-z][A-Za-z0-9_ ]*(\(\d+\))?$/;

type Node = string | { and: Node[] } | { or: Node[] };
const both = (op: 'and' | 'or', items: Node[]): Node => (items.length === 1 ? (items[0] as Node) : op === 'and' ? { and: items } : { or: items });
/** Boolean mode: a plain list is any of its items, and a list whose items all have "+" is all of them. */
const render = (node: Node): string => {
  if (typeof node === 'string') return node;
  if ('and' in node) return `(${node.and.map((n) => `+${render(n)}`).join(' ')})`;
  return `(${node.or.map(render).join(' ')})`;
};

/**
 * Describes a MySQL or MariaDB search table: the text, each row's language codes and a search column
 * with the text's words (as FTS5 folds them) and stems, under a FULLTEXT index, and gives the SQL to
 * create, fill and query it. It runs no SQL itself, except through a runner to rebuild.
 *
 * ```ts
 * const docs = defineMysqlTable({ name: 'docs_search', columns: ['title', 'body'] });
 * for (const sql of docs.createSql()) await connection.query(sql);
 * await connection.query(docs.insertSql(), docs.insertParams(id, spanish, [title, body]));
 * const query = docs.match(userInput, spanish);
 * if (query) {
 *   const sql = `SELECT id, title FROM docs_search WHERE ${docs.matchSql()} ORDER BY ${docs.orderBySql()} LIMIT 20`;
 *   const [rows] = await connection.query(sql, [query, query]);
 * }
 * ```
 */
export function defineMysqlTable<const C extends string>(options: MysqlTableOptions<C>): MysqlTable<C> {
  const { name, idColumn = 'id', idType = 'BIGINT', languageColumn = 'lang', searchColumn = 'search', tag = true, weights } = options;
  if (!Array.isArray(options.columns)) throw new TypeError('columns must be an array of column names');
  // A copy, so changing the caller's array later changes nothing here.
  const columns: readonly C[] = Object.freeze([...options.columns]);
  checkIdentifier('Table name', name);
  if (!columns.length) throw new RangeError('A search table needs at least one column');
  for (const c of columns) checkIdentifier('Column name', c);
  checkIdentifier('Id column name', idColumn);
  checkIdentifier('Language column name', languageColumn);
  checkIdentifier('Search column name', searchColumn);
  if (!ID_TYPE.test(idType)) throw new RangeError(`idType must be a type name such as BIGINT or VARCHAR(64), got "${idType}"`);
  const allColumns = [idColumn, ...columns, languageColumn, searchColumn];
  if (new Set(allColumns.map((c) => c.toLowerCase())).size !== allColumns.length) {
    throw new RangeError('Column names must be unique (MySQL compares them without case)');
  }

  const repeats = weightsOf(columns, weights ?? {});
  for (const r of repeats) if (!Number.isInteger(r) || r < 1 || r > 20) throw new RangeError(`Weights must be whole numbers from 1 to 20, got ${r}`);
  const recorded = fingerprintOf(
    { tag, text: TEXT_FORM, weights: repeats },
    { engine: 'mysql', columns, idColumn, languageColumn, searchColumn },
  );
  const { fingerprint, status } = recorded;
  const analyzerFor = analyzerCache(tag);

  const searchText = (languages: Languages, values: readonly TextInput[]) => {
    if (values.length !== columns.length) throw new RangeError(`Expected ${columns.length} values, got ${values.length}`);
    const analyzers = toArray(languages).map(analyzerFor);
    const out: string[] = [];
    // A token too long to index still takes its place, so a phrase can't run across it.
    const add = (label: string, text: string) => {
      if (text) out.push(token(label, text) ?? GAP);
    };
    // Each column's words, then each column's stems, as many times as its weight says.
    const words = values.map((v) => tokensOf(toStored(v) ?? '').map((t) => t.key));
    const stems = values.map((v) => analyzers.flatMap((a) => a.analyzeText(v).split(' ')).map(key));
    for (const [label, parts] of [[WORD, words], [STEM, stems]] as const) {
      parts.forEach((list, i) => {
        for (let r = 0; r < (repeats[i] as number); r++) {
          // A word that folds to nothing still takes its place, as in FTS5 and PostgreSQL.
          for (const t of list) label === WORD && !t ? out.push(GAP) : add(label, t);
          out.push(GAP);
        }
      });
    }
    return out.join(' ');
  };

  const createSql = () => [
    `CREATE TABLE IF NOT EXISTS ${META_TABLE} (name VARCHAR(255) PRIMARY KEY, value TEXT NOT NULL) DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS ${name} (${idColumn} ${idType} PRIMARY KEY, ${columns.map((c) => `${c} MEDIUMTEXT`).join(', ')}, ` +
      `${languageColumn} VARCHAR(255), ${searchColumn} LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL, ` +
      `FULLTEXT KEY ${name}_${searchColumn} (${searchColumn})) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  ];
  const readFingerprintSql = () => ({ sql: `SELECT value FROM ${META_TABLE} WHERE name = ?`, params: [name] });
  const writeFingerprintSql = () => ({
    sql: `REPLACE INTO ${META_TABLE} (name, value) VALUES (?, ?)`,
    params: [name, fingerprint],
  });

  const select = `SELECT ${idColumn} AS id, ${[...columns, languageColumn].join(', ')} FROM ${name}`;
  const rebuildSql: RebuildSql = {
    name,
    columns,
    languageColumn,
    first: `${select} ORDER BY ${idColumn} LIMIT ?`,
    next: `${select} WHERE ${idColumn} > ? ORDER BY ${idColumn} LIMIT ?`,
    // As bytes: a collation can hold two different texts equal.
    update: `UPDATE ${name} SET ${searchColumn} = ? WHERE ${idColumn} = ?${[languageColumn, ...columns]
      .map((c) => ` AND CAST(CONVERT(${c} USING utf8mb4) AS BINARY) <=> CAST(CONVERT(? USING utf8mb4) AS BINARY)`)
      .join('')}`,
    values: (languages: readonly Language[], text: readonly (string | null)[]) => [searchText(languages, text)],
    readFingerprintSql,
    writeFingerprintSql,
    fingerprint: recorded,
  };

  const matchSql = () => `MATCH(${searchColumn}) AGAINST(? IN BOOLEAN MODE)`;
  return {
    name,
    columns,
    idColumn,
    languageColumn,
    searchColumn,
    fingerprint,
    createSql,
    // The fingerprint is JSON of identifiers and version strings: no backslash, which MySQL would read as an escape.
    migrationSql: () => [...createSql(), `INSERT IGNORE INTO ${META_TABLE} (name, value) VALUES (${sqlString(name)}, ${sqlString(fingerprint)})`],
    // The fingerprint goes too, so the new table's migration records its own (a fingerprint left
    // behind would be kept by the migration, and report the new table as needing a rebuild).
    dropSql: () => [`DROP TABLE IF EXISTS ${name}`, createSql()[0] as string, `DELETE FROM ${META_TABLE} WHERE name = ${sqlString(name)}`],
    writeFingerprintSql,
    readFingerprintSql,
    status,
    isStale: (s) => status(s) !== 'current',
    rebuildStems: (runner, rebuildOptions) => rebuildRows(runner, rebuildSql, rebuildOptions),
    upgrade: (runner, rebuildOptions) => upgradeWith(runner, rebuildSql, rebuildOptions),
    searchText,
    insertSql: () =>
      `REPLACE INTO ${name} (${[idColumn, ...columns, languageColumn, searchColumn].join(', ')}) VALUES (${['?', ...columns.map(() => '?'), '?', '?'].join(', ')})`,
    insertParams: (id, languages, values) => [id, ...values.map(toStored), codesOf(languages), searchText(languages, values)],
    deleteSql: () => `DELETE FROM ${name} WHERE ${idColumn} = ?`,
    match: (query, languages, matchOptions = {}) => {
      const { groups, excluded } = plan(query, toArray(languages).map(analyzerFor), tag, matchOptions);
      const any = matchOptions.mode === 'any';
      // FTS5 folds case and accents in every column, the stems' too. Null: a token too long to be indexed.
      const one = (label: string, text: string, prefix: boolean): string | null => {
        const t = token(label, key(text));
        return t && (prefix ? `${t}*` : t);
      };
      // Words in order: a phrase. Boolean mode has no prefix in a phrase, so a phrase that ends in a
      // prefix becomes the phrase before it and the prefix, anywhere in the row.
      const inOrder = (label: string, parts: readonly string[], prefix: boolean): Node | null => {
        const tokens = parts.map((p) => token(label, key(p)));
        if (tokens.includes(null)) return null;
        const all = tokens as string[];
        if (all.length === 1) return prefix ? `${all[0]}*` : (all[0] as string);
        if (!prefix) return `"${all.join(' ')}"`;
        const head = all.slice(0, -1);
        return both('and', [head.length === 1 ? (head[0] as string) : `"${head.join(' ')}"`, `${all.at(-1)}*`]);
      };
      // As FTS5 does for the stem columns: in order for a phrase or an exclusion, else as the mode says.
      const splitMatch = ({ stems, prefix }: TermSplit, ordered: boolean): Node[] => {
        if (ordered) {
          const n = inOrder(STEM, stems, prefix);
          return n === null ? [] : [n];
        }
        const each = stems.map((s, i) => one(STEM, s, prefix && i === stems.length - 1));
        if (each.includes(null)) return [];
        const unique = [...new Set(each as string[])];
        return any ? unique : [both('and', unique)];
      };
      // Null when the term can match nothing.
      const term = (t: PlannedTerm, isExcluded = false): Node | null => {
        if (t.parts) {
          const parts = t.parts.map((p) => term(p, isExcluded));
          return parts.includes(null) ? null : both('and', parts as Node[]);
        }
        const keys = tokensOf(t.words.join(' '))
          .map((k) => k.key)
          .filter(Boolean);
        const exact = keys.length ? inOrder(WORD, keys, t.prefix) : null;
        const stems = t.stems.map((s) => one(STEM, s, false)).filter((s) => s !== null);
        const alternatives: Node[] = [];
        const seen = new Set<string>();
        for (const n of [...(exact === null ? [] : [exact]), ...stems, ...t.splits.flatMap((s) => splitMatch(s, t.phrase || isExcluded))]) {
          const r = render(n);
          if (!seen.has(r)) {
            seen.add(r);
            alternatives.push(n);
          }
        }
        return alternatives.length ? both('or', alternatives) : null;
      };
      const group = (g: readonly PlannedTerm[]) => {
        const terms = g.map((t) => term(t)).filter((t) => t !== null);
        return terms.length ? both('or', terms) : null;
      };
      const built = groups.map(group);
      // In `all` mode, a group that can match nothing means no row can match.
      if (!any && built.includes(null)) return null;
      const positive = built.filter((g) => g !== null);
      if (!positive.length) return null;
      const excludedTerms = excluded.map((t) => term(t, true)).filter((t) => t !== null);
      const head = any ? (excludedTerms.length ? `+${render(both('or', positive))}` : positive.map(render).join(' ')) : positive.map((g) => `+${render(g)}`).join(' ');
      return [head, ...excludedTerms.map((t) => `-${render(t)}`)].join(' ');
    },
    matchSql,
    highlighter: (query, languages, matchOptions = {}) => {
      const analyzersFor = (l: Languages) => toArray(l).map(analyzerFor);
      const queryAnalyzers = analyzersFor(languages);
      const terms = plan(query, queryAnalyzers, tag, matchOptions).groups.flatMap((g) => g.flatMap((t) => t.parts ?? [t]));
      return createHighlighter(terms, queryAnalyzers, analyzersFor);
    },
    rank: matchSql,
    orderBySql: () => `${matchSql()} DESC`,
  };
}

/** A runner for {@link MysqlTable.rebuildStems} and upgrade over mysql2's promise API, or a client that returns the rows alone. */
export function mysqlRunner(client: MysqlClientLike): SqlRunner {
  // mysql2 gives [rows, fields]; other clients may give the rows.
  const rows = (result: unknown) =>
    (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result) as Record<string, unknown>[];
  return {
    all: async (sql, params) => rows(await client.query(sql, [...params])),
    run: (sql, params) => client.query(sql, [...params]),
  };
}

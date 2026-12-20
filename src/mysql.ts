// MySQL and MariaDB: the same words, stems and queries as the FTS5 table, in a FULLTEXT-indexed text
// column. The package writes that text and the boolean mode query itself, in tokens InnoDB's parser
// keeps whole, so words are split and folded as FTS5 splits and folds them, in every language.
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
  rebuildRows,
  type SqlRunner,
  type SqlValue,
  sqlString,
  type TermSplit,
  toArray,
  toStored,
  type UpgradeResult,
  upgradeWith,
} from './search';

export interface MysqlTableOptions {
  /** The table's name. Letters, digits and underscores. */
  name: string;
  /** The text columns, for example `['title', 'body']`. */
  columns: readonly string[];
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
  weights?: Readonly<Record<string, number>>;
}

/**
 * A client whose `query(sql, params)` returns `[rows, fields]`, as mysql2's promise API does (a
 * connection or a pool), or the rows alone.
 */
export interface MysqlClientLike {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

export interface MysqlTable {
  readonly name: string;
  readonly columns: readonly string[];
  readonly idColumn: string;
  readonly languageColumn: string;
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
  /** SQL to drop the table, when {@link MysqlTable.status} says `table`. */
  dropSql(): string;
  /** SQL and parameters to record the current fingerprint, after (re)building the index. */
  writeFingerprint(): { sql: string; params: [string, string] };
  /** SQL and parameters to read the stored fingerprint: one row with a `value` column, or none. */
  readFingerprint(): { sql: string; params: [string] };
  /** What the stored fingerprint means for the table, as for the FTS5 table: see {@link IndexStatus}. */
  status(stored: string | null | undefined): IndexStatus;
  /** True unless {@link MysqlTable.status} is `current`. */
  isStale(stored: string | null | undefined): boolean;
  /**
   * Recomputes every row's search text from its text and recorded languages, in batches, then
   * records the fingerprint. Returns the number of rows. Rows whose language isn't in `languages` throw.
   */
  rebuildStems(runner: SqlRunner, options: RebuildOptions): Promise<number>;
  /** Reads the stored fingerprint and, if the status is `stems`, rebuilds the search text in place. */
  upgrade(runner: SqlRunner, options: RebuildOptions): Promise<UpgradeResult>;
  /** The search text for one row, given its text values in column order. */
  searchText(languages: Languages, values: readonly TextInput[]): string;
  /**
   * `REPLACE INTO <name> (<id>, <columns>, <language column>, <search column>) VALUES (?, …)`, which
   * replaces the row if its id is there already.
   */
  insertSql(): string;
  /** The parameters for insertSql: the id, the text values (as NFC), the language codes and the search text. */
  insertParams(id: SqlValue, languages: Languages, values: readonly TextInput[]): SqlValue[];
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
   * InnoDB's relevance for ORDER BY, highest first (`DESC`): the same expression as matchSql(), so
   * it takes match()'s query as a parameter again. MySQL computes it once.
   */
  rank(): string;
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
const TEXT_FORM = 1;

/**
 * The code points of the Basic Multilingual Plane, among those FTS5 keeps in tokens (letters,
 * numbers, marks and private use), that InnoDB's parser takes as separators in utf8mb4 in MySQL 8.4
 * and MariaDB 11.4: start in base 36, then "-" and the length less one. Code points above U+FFFF are
 * all separators. Each is written as "_" and four base-36 digits. test/mysql.test.ts checks this list
 * against the server.
 */
const SEPARATORS =
  'ks og-7 ov r3 w7 104-r 128 13c 167 17a-a 18b-4 19b 1gu-h 1kt-77 1tm-1 1u6-1 1ud-2 1v5-9 1vk 1z0-2 21d 22d 261-6 284 28l 28y-1 29e-5 2c0 2dc 2dg 2es 2f0-1 2fs-5 2g2-1 2go-9 2jh 2k1-g 2kk 2ll 2m2-3 2mc 2mm-8 2mw-7 2n6-1 2nk-h 2qu-9 2va 2vd 2vg 2vi-5 2vs 2w0 2w8-1 2wc 2wq 2xa 2xq-1 31n-1 32k-3 36q 36w 36z 377-2 37e-5 38a-1v 3bb-6 3ct-2 3fe-4 3hf-4 3ju-5 3tp-1 3xx-8 4fr-8 4j5-7 4jx 4k5-a 4ok-1 4r3 4u0 4ve-23 4yl-1 52i-1 53u 55s-4u 5e4 5fk-ai 5vv-1e 61o-3 64a-5 6fp-7 6i8 6kw-2 6md-4 8q7 8rj 8rx-6 8s8-7 8vf-8 8x3-6 8yu-1 8zj 928-27 9pp-2 9tk-7 9xk-7 fcm-9 vja-k vjw-1v wk0-f5 x0b-6c x7w-9 xa8-op 16ls-6kv 1df2-1 1dgr-2 1e78-b';
let separators: Uint8Array | undefined;
/** What FTS5 keeps in a token. The list above covers these; anything else is written out too. */
const TOKEN_CHAR = /^[\p{L}\p{N}\p{Co}\p{M}]$/u;
const isSeparator = (cp: number) => {
  if (cp > 0xffff || !TOKEN_CHAR.test(String.fromCharCode(cp))) return true;
  if (!separators) {
    const table = new Uint8Array(0x10000);
    for (const range of SEPARATORS.split(' ')) {
      const [start, extra] = range.split('-');
      const from = Number.parseInt(start as string, 36);
      const to = from + (extra ? Number.parseInt(extra, 36) : 0);
      table.fill(1, from, to + 1);
    }
    separators = table;
  }
  return separators[cp] === 1;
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
 *   const sql = `SELECT id, title FROM docs_search WHERE ${docs.matchSql()} ORDER BY ${docs.rank()} DESC LIMIT 20`;
 *   const [rows] = await connection.query(sql, [query, query]);
 * }
 * ```
 */
export function defineMysqlTable(options: MysqlTableOptions): MysqlTable {
  const { name, columns, idColumn = 'id', idType = 'BIGINT', languageColumn = 'lang', searchColumn = 'search', tag = true, weights = {} } = options;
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

  for (const c of Object.keys(weights)) if (!columns.includes(c)) throw new RangeError(`weights names "${c}", which isn't a column`);
  const repeats = columns.map((c) => weights[c] ?? 1);
  for (const r of repeats) if (!Number.isInteger(r) || r < 1 || r > 20) throw new RangeError(`Weights must be whole numbers from 1 to 20, got ${r}`);
  const { fingerprint, status } = fingerprintOf(
    { tag, text: TEXT_FORM, weights: repeats },
    { engine: 'mysql', columns, idColumn, languageColumn, searchColumn },
  );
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
          for (const t of list) add(label, t);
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
  const readFingerprint = () => ({ sql: `SELECT value FROM ${META_TABLE} WHERE name = ?`, params: [name] as [string] });
  const writeFingerprint = () => ({
    sql: `REPLACE INTO ${META_TABLE} (name, value) VALUES (?, ?)`,
    params: [name, fingerprint] as [string, string],
  });

  const select = `SELECT ${idColumn} AS id, ${[...columns, languageColumn].join(', ')} FROM ${name}`;
  const rebuildStems = (runner: SqlRunner, rebuildOptions: RebuildOptions) =>
    rebuildRows(
      runner,
      {
        name,
        columns,
        languageColumn,
        first: `${select} ORDER BY ${idColumn} LIMIT ?`,
        next: `${select} WHERE ${idColumn} > ? ORDER BY ${idColumn} LIMIT ?`,
        update: `UPDATE ${name} SET ${searchColumn} = ? WHERE ${idColumn} = ?`,
        values: (languages: readonly Language[], text: readonly (string | null)[]) => [searchText(languages, text)],
        writeFingerprint,
      },
      rebuildOptions,
    );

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
    dropSql: () => `DROP TABLE IF EXISTS ${name}`,
    writeFingerprint,
    readFingerprint,
    status,
    isStale: (s) => status(s) !== 'current',
    rebuildStems,
    upgrade: (runner, rebuildOptions) => upgradeWith(runner, readFingerprint, status, () => rebuildStems(runner, rebuildOptions)),
    searchText,
    insertSql: () =>
      `REPLACE INTO ${name} (${[idColumn, ...columns, languageColumn, searchColumn].join(', ')}) VALUES (${['?', ...columns.map(() => '?'), '?', '?'].join(', ')})`,
    insertParams: (id, languages, values) => [id, ...values.map(toStored), codesOf(languages), searchText(languages, values)],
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
  };
}

/** A runner for {@link MysqlTable.rebuildStems} and upgrade over mysql2's promise API, or a client that returns the rows alone. */
export const mysqlRunner = (client: MysqlClientLike): SqlRunner => {
  // mysql2 gives [rows, fields]; other clients may give the rows.
  const rows = (result: unknown) =>
    (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result) as Record<string, unknown>[];
  return {
    all: async (sql, params) => rows(await client.query(sql, [...params])),
    run: (sql, params) => client.query(sql, [...params]),
  };
};

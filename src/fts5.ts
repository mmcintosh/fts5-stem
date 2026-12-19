import { ANALYZER_VERSION, type Analyzer, createAnalyzer, type StemSpan, type TextInput } from './analyzer';
import type { Language } from './language';
import { createHighlighter, type Highlighter } from './highlight';
import { foldDiacritics, stopWordKey } from './normalize';
import { type ParsedQuery, type ParseOptions, parseQuery, type QueryTerm } from './query';
import type { Synonyms } from './synonyms';

/**
 * The FTS5 tokenizer for search tables. `categories 'L* N* Co M*'` keeps combining marks inside
 * words: without it, unicode61 splits Hindi, Nepali, Bengali, Telugu, Tamil and Thai words at
 * every vowel sign, and a stem would be indexed as several tokens. `remove_diacritics 2` folds
 * Latin accents.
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
  /**
   * Synonym lists from {@link defineSynonyms}, for the query's languages. A word in a list is
   * searched for as itself or any of its synonyms, each through its stems too, and a synonym of
   * several words as a phrase. Words typed in a row are matched with the longest entry first:
   * `nueva york` as a whole, before `york` alone. Not in a phrase, nor the word being typed; an
   * excluded word excludes its synonyms too. Looked up before stop words are left out, so an entry
   * keeps its stop words.
   */
  synonyms?: Synonyms | readonly Synonyms[];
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
   * it beat 1 in all eleven languages with stems measured, by 0.012 to 0.045 nDCG@10. 8 scored
   * slightly higher in Indonesian, Arabic, Finnish and Telugu, and lower in Hindi and Persian.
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
 * A query term as match() searches for it: a row matches through the term's own words, any of its
 * stems, or any of its splits.
 */
export interface PlannedTerm extends QueryTerm {
  /** The word's stems, in the query's languages that are written with spaces. None for a phrase. */
  readonly stems: readonly string[];
  /**
   * For each of the query's languages written without spaces, the stems of the words it splits into,
   * in order. Several for an unfinished word, which could end in more than one way.
   */
  readonly splits: readonly TermSplit[];
  /** A synonym the query's words were given ({@link MatchOptions.synonyms}), not a word typed. */
  readonly synonym?: boolean;
  /**
   * Words typed in a row that make up a synonym entry, in `all` mode: the term matches where every
   * one of them does, as without synonyms. Its own words, stems and splits are then unused.
   */
  readonly parts?: readonly PlannedTerm[];
}
/** A query term before planning, as withSynonyms gives it. */
type Term = QueryTerm & { readonly synonym?: boolean; readonly parts?: readonly QueryTerm[] };
interface TermSplit {
  readonly stems: readonly string[];
  /** The last one is a prefix. */
  readonly prefix: boolean;
}

/** How many of the words that an unfinished one was split into may be joined to make its prefix. Measured: 3 finds 98 to 99%. */
const UNFINISHED = 3;

/**
 * The query with its synonyms added: each plain word becomes a group of the word and its synonyms.
 * Plain words in a row that make up an entry, the longest first, give a group of the words, all
 * required, and the entry's synonyms; in `any` mode, the words stay as they were, and the synonyms
 * are a group of their own. Either way the query finds what it found without synonyms.
 */
const withSynonyms = (parsed: ParsedQuery, option: MatchOptions['synonyms'], any: boolean): ParsedQuery => {
  const lists = option ? ((Array.isArray(option) ? option : [option]) as readonly Synonyms[]) : [];
  if (!lists.length) return parsed;
  const longest = Math.max(...lists.map((l) => l.longest));
  const fold = (words: readonly string[]) => words.map(stopWordKey).join(' ');
  const synonymsOf = (words: readonly string[]): QueryTerm[] => {
    const seen = new Set([fold(words)]);
    const out: QueryTerm[] = [];
    for (const list of lists) {
      for (const w of list.synonymsOf(words)) {
        if (seen.has(fold(w))) continue;
        seen.add(fold(w));
        out.push({ words: w, phrase: w.length > 1, prefix: false, synonym: true } as Term);
      }
    }
    return out;
  };
  const plainWord = (t: QueryTerm | undefined) => !!t && !t.phrase && !t.prefix && t.words.length === 1;
  const withOwn = (t: QueryTerm) => (plainWord(t) ? [t, ...synonymsOf(t.words)] : [t]);
  const groups: QueryTerm[][] = [];
  const from = parsed.groups;
  for (let i = 0; i < from.length; i++) {
    const g = from[i] as readonly QueryTerm[];
    // Plain words in a row, each a group of its own: the longest run that is an entry.
    let run = 0;
    while (run < longest && i + run < from.length && from[i + run]?.length === 1 && plainWord(from[i + run]?.[0])) run++;
    let matched = 0;
    for (let n = run; n >= 2 && !matched; n--) {
      const words = from.slice(i, i + n).map((x) => x[0]?.words[0] as string);
      const synonyms = synonymsOf(words);
      if (synonyms.length) {
        const typed = from.slice(i, i + n).map((x) => x[0] as QueryTerm);
        if (any) groups.push(...typed.map((t) => [t]), synonyms);
        else groups.push([{ words, phrase: false, prefix: false, parts: typed } as Term, ...synonyms]);
        matched = n;
      }
    }
    if (matched) i += matched - 1;
    else groups.push(g.flatMap(withOwn));
  }
  return { groups, excluded: parsed.excluded.flatMap(withOwn) };
};

/**
 * The groups and exclusions match() searches for: a word required twice is required once, and stop
 * words are left out of plain single-word groups, unless that would leave nothing. The words that
 * unspaced text splits into count as words, for stop words and for maxWords.
 */
const plan = (query: TextInput, analyzers: readonly Analyzer[], tag: boolean, options: MatchOptions) => {
  const parsed = withSynonyms(parseQuery(query, options), options.synonyms, options.mode === 'any');
  const keys = options.stopWords?.size ? stopKeys(options.stopWords) : null;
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
  if (keys) {
    // Never a synonym: a group of synonyms alone (in `any` mode) is kept whatever its words.
    const plain = (g: readonly Term[]) => g.length === 1 && !g[0]?.phrase && !g[0]?.prefix && !g[0]?.synonym;
    const kept = groups.filter((g) => !(plain(g) && keys.has(stopWordKey(g[0]?.words[0] as string))));
    if (kept.length) groups = kept;
  }

  const splitting = analyzers.filter((a) => a.language.createSplitter);
  const stemming = analyzers.filter((a) => !a.language.createSplitter);
  const minPrefix = Math.min(options.minPrefixLength ?? 3, 2);
  const split = (a: Analyzer, t: QueryTerm, leaveOut: ReadonlySet<string> | null): TermSplit[] => {
    const text = t.words.join(' ');
    const found = a.stemSpans(text);
    // As written, and in the one form the analyzer gives a word however it was typed.
    const wanted = ({ start, end }: StemSpan) => {
      const word = text.slice(start, end);
      return !leaveOut?.has(stopWordKey(word)) && !leaveOut?.has(stopWordKey(a.stemWord(word)));
    };
    const stems = (spans: readonly StemSpan[]) => spans.filter(wanted).map((s) => s.stem);
    const last = found.at(-1);
    if (!t.prefix || !last) return [{ stems: stems(found), prefix: false }];
    // An unfinished word is often split into several (นักเรี, for นักเรียน, into นัก and เรี), so
    // the prefix is the last one, the last two joined, or the last three.
    const out: TermSplit[] = [];
    for (let i = found.length - 1; i >= 0 && i >= found.length - UNFINISHED; i--) {
      const { start, end, stem } = found[i] as StemSpan;
      if (end !== (found[i + 1]?.start ?? end)) break;
      const before = stems(found.slice(0, i));
      const typed = text.slice(start, last.end);
      // One letter starts a great many words: leave it out until there's more.
      if (before.length && [...typed].length < minPrefix) out.push({ stems: before, prefix: false });
      else if (i === found.length - 1) out.push({ stems: [...before, stem], prefix: true });
      else {
        // Joined, it can be too long to be a word. The tag alone would match every row.
        const joined = a.stemWord(typed);
        if (joined) out.push({ stems: [...before, `${tag ? a.language.code : ''}${joined}`], prefix: true });
      }
    }
    return out;
  };
  const planTerm = ({ parts, ...t }: Term, leaveOut: ReadonlySet<string> | null): PlannedTerm => {
    if (parts) {
      // As the words would be searched on their own: stop words left out, unless they all are.
      const kept = keys ? parts.filter((p) => !keys.has(stopWordKey(p.words[0] as string))) : parts;
      return { ...t, stems: [], splits: [], parts: (kept.length ? kept : parts).map((p) => planTerm(p, leaveOut)) };
    }
    return {
      ...t,
      stems: t.phrase ? [] : [...new Set(stemming.flatMap((a) => a.analyzeQuery(t.words[0])))],
      splits: splitting.flatMap((a) => split(a, t, leaveOut)).filter((s) => s.stems.length),
    };
  };
  const planGroups = (stop: ReadonlySet<string> | null) =>
    groups.map((g) => g.map((t) => planTerm(t, g.length === 1 && !t.phrase ? stop : null)));
  let planned = planGroups(keys);
  const excluded = parsed.excluded.map((t) => planTerm(t, null));
  if (!splitting.length) return { groups: planned, excluded };

  if (keys) {
    // A term that was stop words throughout is left out, like a stop word on its own. Not one that has
    // no words to split into in the first place.
    const kept = planned.filter(([t, ...more]) => !t || more.length || t.phrase || t.splits.length || !planTerm(t, null).splits.length);
    planned = kept.length ? kept : planGroups(null);
  }
  // parseQuery counted unspaced text as one word. A phrase or word cut short keeps its first words;
  // an exclusion cut short would exclude more than was asked, and is left out.
  let budget = options.maxWords ?? 32;
  const size = (t: PlannedTerm) => Math.max(t.words.length, ...t.splits.map((s) => s.stems.length));
  const within = (t: PlannedTerm): PlannedTerm[] => {
    if (t.synonym) return [t];
    if (budget <= 0) return [];
    const left = budget;
    budget -= size(t);
    if (budget >= 0) return [t];
    const words = t.words.slice(0, left);
    if (t.parts) return [{ ...t, words, parts: t.parts.slice(0, left) }];
    return [{ ...t, words, prefix: t.prefix && words.length === t.words.length, splits: t.splits.map((s) => (s.stems.length > left ? { stems: s.stems.slice(0, left), prefix: false } : s)) }];
  };
  return {
    groups: planned.map((g) => g.flatMap(within)).filter((g) => g.length),
    excluded: excluded.filter((t) => {
      if (t.synonym) return true;
      const n = size(t);
      if (n > budget) return false;
      budget -= n;
      return true;
    }),
  };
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
    rank: ({ weights = {}, stemWeight = 4 } = {}) => {
      const w = columns.map((c) => weights[c] ?? 1);
      for (const x of [...w, stemWeight]) {
        if (!Number.isFinite(x) || x < 0) throw new RangeError(`Weights must be finite and not negative, got ${x}`);
      }
      return `bm25(${name}, ${[...w, ...w.map((x) => x * stemWeight)].join(', ')})`;
    },
  };
}

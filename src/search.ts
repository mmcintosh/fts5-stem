// What every engine's search table shares: the query plan (words, stems, splits, synonyms, stop
// words), the options, the fingerprint and the stem rebuild. The SQL is each engine's own.
import { ANALYZER_VERSION, type Analyzer, createAnalyzer, type StemSpan, type TextInput } from './analyzer';
import { LANGUAGE_CODES, OUTPUT_VERSIONS } from './codes';
import type { Language } from './language';
import { foldDiacritics, stopWordKey } from './normalize';
import { type ParsedQuery, type ParseOptions, parseQuery, type QueryTerm } from './query';
import type { Synonyms } from './synonyms';

/** The table that records each search table's fingerprint (see {@link SearchTable.isStale}). */
export const META_TABLE = 'fts5_stem_meta';

/** Which languages a row or a query is in: one, several (a query), or none (exact matching only). */
export type Languages = Language | readonly Language[] | null | undefined;

/** How {@link SearchTable.match} reads a query, on top of how {@link parseQuery} reads it. */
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
   * Only plain words are left out: never words in a phrase, joined by `OR`, excluded or being typed.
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
 * - `stems`: the analyzer or the tag option changed, a rebuild isn't finished, or no fingerprint was
 *   recorded. Rebuild the stem columns in place with {@link SearchTable.upgrade}.
 * - `table`: the tokenizer or the columns changed. Drop the table and its fingerprint
 *   ({@link SearchTable.dropSql}), create it again ({@link SearchTable.migrationSql}) and refill it
 *   from your own data.
 */
export type IndexStatus = 'current' | 'stems' | 'table';

/**
 * Runs SQL for {@link SearchTable.rebuildStems}, {@link SearchTable.upgrade} and a word list, over
 * whichever client you use: SQLite, PostgreSQL or MySQL. `d1Runner`, `durableObjectRunner` and `sqliteRunner` make one for D1,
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
  batch?(statements: readonly { readonly sql: string; readonly params: readonly SqlValue[] }[]): unknown;
}

/** A value bound to a SQL parameter. */
export type SqlValue = string | number | bigint | null;

/** A statement and the values for its parameters, in order. */
export interface SqlStatement {
  /** The SQL, with `?` or `$1` parameters as the engine takes them. */
  readonly sql: string;
  /** The values for the parameters, in order. */
  readonly params: SqlValue[];
}

/** What {@link SearchTable.rebuildStems} and upgrade need to know about the rows. */
export interface RebuildOptions {
  /** The languages the rows may be in; each row's codes are looked up here. */
  languages: readonly Language[];
  /** Rows read and updated at a time. Default 100. */
  batchSize?: number;
  /**
   * The most rows to go through in this call. Default: all of them. When it stops there, the result's
   * `more` is true: call again, in another request if you like, and it goes on from the next row.
   * It needs ids that are numbers or strings: with others, such as dates, it throws.
   */
  maxRows?: number;
  /**
   * Start from the first row, even if an earlier rebuild stopped part way. Default false. With
   * `maxRows`, pass it to the first call only: each call with it starts over.
   */
  restart?: boolean;
}

/** What one call of {@link SearchTable.rebuildStems} did. */
export interface RebuildResult {
  /** The rows whose stems were rebuilt in this call. Rows gone through and left as they were don't count. */
  readonly rows: number;
  /** True when it stopped at `maxRows`: call again to go on. The index is current once it's false. */
  readonly more: boolean;
}

/** What {@link SearchTable.upgrade} found, and the rows it rebuilt. */
export interface UpgradeResult extends RebuildResult {
  /**
   * The status before the upgrade. After it, `stems` is `current`, unless there is `more` to do;
   * `table` is unchanged.
   */
  readonly status: IndexStatus;
}

/** How a search table ranks rows: see each table's `rank()`. `C` is the table's column names. */
export interface RankOptions<C extends string = string> {
  /** Each text column's weight, by name. Columns not listed weigh 1; a name that isn't a column throws. */
  weights?: Readonly<Partial<Record<C, number>>>;
  /**
   * The stem columns' weight, as a multiple of their text columns' weights. Default 4: on MIRACL
   * it beat 1 in all eleven languages with stems measured, by 0.012 to 0.045 nDCG@10. 8 scored
   * slightly higher in Indonesian, Arabic, Finnish and Telugu, and lower in Hindi and Persian.
   */
  stemWeight?: number;
}

/** Each column's weight, in column order: 1 where none is given. Throws for a name that isn't a column. */
export const weightsOf = (columns: readonly string[], weights: Readonly<Partial<Record<string, number>>>): number[] => {
  for (const c of Object.keys(weights)) if (!columns.includes(c)) throw new RangeError(`weights names "${c}", which isn't a column`);
  return columns.map((c) => (Object.hasOwn(weights, c) ? (weights[c] ?? 1) : 1));
};

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const checkIdentifier = (kind: string, value: string) => {
  if (!IDENTIFIER.test(value)) throw new RangeError(`${kind} must be letters, digits and underscores, got "${value}"`);
};
export const toArray = (languages: Languages): readonly Language[] =>
  languages ? ((Array.isArray(languages) ? languages : [languages]) as readonly Language[]) : [];
/**
 * Text as stored in the exact columns: NFC. FTS5 removes accents from a decomposed Cyrillic or Greek
 * letter but not from the composed one, so NFD text would not match a query typed in NFC.
 */
export const toStored = (value: TextInput) => (typeof value === 'string' ? value.normalize('NFC') : (value ?? null));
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
export const sqlString = (s: string) => `'${s.replaceAll("'", "''")}'`;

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
export interface TermSplit {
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
export const plan = (query: TextInput, analyzers: readonly Analyzer[], tag: boolean, options: MatchOptions) => {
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

/** One analyzer per language, made when first needed. */
export const analyzerCache = (tag: boolean) => {
  const analyzers = new Map<string, Analyzer>();
  return (language: Language) => {
    let a = analyzers.get(language.code);
    if (!a) {
      a = createAnalyzer(language, { tag });
      analyzers.set(language.code, a);
    }
    return a;
  };
};

/** A search table's fingerprint, from {@link fingerprintOf}. */
export interface Fingerprint {
  fingerprint: string;
  status: (stored: string | null | undefined) => IndexStatus;
  /**
   * The package's languages whose rows need new stems, for a stored fingerprint that is `stems`: those
   * whose outputVersion differs. Null when every row does: something else changed too, or it isn't known.
   */
  changed: (stored: string | null | undefined) => ReadonlySet<string> | null;
  /**
   * What to store while a rebuild is part way: it has done the rows up to the id `after`, or, when
   * that is undefined, it has started. Null for an id that can't be stored.
   */
  progress: (after: SqlValue | undefined, only: ReadonlySet<string> | null) => string | null;
  /**
   * For a stored, unfinished rebuild to this same fingerprint: the last id done, undefined when it
   * had only started, and the languages it rebuilds. Undefined for anything else.
   */
  unfinished: (stored: string | null | undefined) => { after: SqlValue | undefined; only: ReadonlySet<string> | null } | undefined;
}

/**
 * The analyzer version when output versions began, with every language at 1. Its fingerprints don't
 * say so, to stay as they were stored before; later ones list the languages above 1.
 */
const FIRST_ANALYZER = 'fts5-stem-3+snowball-3.2.1';

/**
 * The fingerprint of a search table, and what a stored one means for it. `table` holds what only a
 * new table changes; `stems`, with the analyzer version, what rebuilding the stems changes.
 *
 * While a rebuild is part way, the stored value is `table` and a `rebuild` key: the fingerprint it is
 * rebuilding to, and how far it got. That is `stems` to every version of the package, the one that
 * wrote the old stems included, since the table then holds both.
 *
 * `analyzer` and `languages` are this package's own; the tests pass others.
 */
export const fingerprintOf = (
  stems: Record<string, unknown>,
  table: Record<string, unknown>,
  analyzer = ANALYZER_VERSION,
  languages = OUTPUT_VERSIONS,
): Fingerprint => {
  const fingerprint = JSON.stringify({ analyzer, ...(analyzer !== FIRST_ANALYZER && { languages }), ...stems, ...table });
  const parse = (stored: string): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(stored);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  };
  const has = (parsed: Record<string, unknown>, part: Record<string, unknown>) =>
    Object.entries(part).every(([k, v]) => JSON.stringify(parsed[k]) === JSON.stringify(v));
  const status = (stored: string | null | undefined): IndexStatus => {
    if (stored === fingerprint) return 'current';
    if (stored === null || stored === undefined) return 'stems';
    const parsed = parse(stored);
    return parsed && has(parsed, table) ? 'stems' : 'table';
  };
  const changed = (stored: string | null | undefined) => {
    const parsed = stored ? parse(stored) : null;
    if (!parsed || !has(parsed, stems)) return null;
    const before = (parsed.languages ?? (parsed.analyzer === FIRST_ANALYZER ? {} : null)) as Record<string, number> | null;
    if (!before) return null;
    return new Set([...Object.keys(before), ...Object.keys(languages)].filter((code) => (before[code] ?? 1) !== (languages[code] ?? 1)));
  };
  // JSON has no bigint, and a number would lose the digits of a large one.
  const progress = (after: SqlValue | undefined, only: ReadonlySet<string> | null) => {
    const id = typeof after === 'bigint' ? { bigint: String(after) } : after;
    if (after !== undefined && typeof after !== 'bigint' && typeof after !== 'string' && !Number.isFinite(after)) return null;
    return JSON.stringify({ ...table, rebuild: { to: fingerprint, after: id, ...(only && { only: [...only] }) } });
  };
  const unfinished = (stored: string | null | undefined) => {
    const rebuild = (stored ? parse(stored)?.rebuild : undefined) as
      | { to?: string; after?: SqlValue | { bigint: string }; only?: string[] }
      | undefined;
    if (rebuild?.to !== fingerprint) return undefined;
    const after = rebuild.after && typeof rebuild.after === 'object' ? BigInt(rebuild.after.bigint) : (rebuild.after ?? undefined);
    return { after, only: rebuild.only ? new Set(rebuild.only) : null };
  };
  return { fingerprint, status, changed, progress, unfinished };
};

/** The space-separated language codes recorded with a row, or null for none. */
export const codesOf = (languages: Languages) => {
  const list = toArray(languages);
  return list.length ? list.map((l) => l.code).join(' ') : null;
};

export interface RebuildSql {
  /** The table, for error messages. */
  name: string;
  columns: readonly string[];
  languageColumn: string;
  /** Selects `id`, the columns and the language column: the first batch, with the batch size as its one parameter. */
  first: string;
  /** The same after a given id: the last id and the batch size as parameters. */
  next: string;
  /**
   * Updates one row, if it still has the language codes and text it was read with: the values given
   * by `values`, then the id, the codes and each column's text. A row changed since then was written
   * with its new stems, which the ones worked out from the old text must not replace.
   */
  update: string;
  /** The values that update sets, for a row's languages and text. */
  values: (languages: readonly Language[], text: readonly (string | null)[]) => SqlValue[];
  readFingerprintSql: () => SqlStatement;
  writeFingerprintSql: () => SqlStatement;
  fingerprint: Fingerprint;
}

const storedFingerprint = async (runner: SqlRunner, { readFingerprintSql }: Pick<RebuildSql, 'readFingerprintSql'>) => {
  const { sql, params } = readFingerprintSql();
  const value = (await runner.all(sql, params))[0]?.value;
  return typeof value === 'string' ? value : null;
};

const PACKAGE_CODES: ReadonlySet<string> = /* @__PURE__ */ new Set(LANGUAGE_CODES);

const positive = (name: string, value: number) => {
  if (!Number.isInteger(value) || value < 1) throw new RangeError(`${name} must be a positive integer, got ${value}`);
};

/**
 * Recomputes every row's indexed values from its text and recorded languages, in batches, then
 * records the fingerprint. With each batch it records how far it got, so a call that was cut short,
 * or stopped at `maxRows`, is taken up by the next one. No row changes while the table is recorded as
 * current, for this version or another: that is written in the batch's own transaction or, where the
 * runner has none, before the first row.
 *
 * `upgradeFrom` is the recorded fingerprint when upgrading: rows in none of the languages that
 * changed since are then left as they are. Without it, every row is rebuilt.
 */
export const rebuildRows = async (runner: SqlRunner, sql: RebuildSql, options: RebuildOptions, upgradeFrom?: string | null): Promise<RebuildResult> => {
  const { languages, batchSize = 100, maxRows, restart = false } = options;
  positive('batchSize', batchSize);
  if (maxRows !== undefined) positive('maxRows', maxRows);
  const byCode = (code: string) => {
    const language = languages.find((l) => l.code === code);
    if (!language) throw new RangeError(`A row of ${sql.name} is in "${code}", which isn't among the languages given`);
    return language;
  };
  const write = sql.writeFingerprintSql();
  const upgrading = upgradeFrom !== undefined;
  const stored = upgrading ? upgradeFrom : await storedFingerprint(runner, sql);
  if (sql.fingerprint.status(stored) === 'table') {
    throw new Error(`${sql.name} was created with other columns or another tokenizer: it needs a new table, which rebuilding stems doesn't make`);
  }
  // Keyset pagination: each batch starts after the last id of the one before.
  const earlier = restart ? undefined : sql.fingerprint.unfinished(stored);
  // A rebuild of every row doesn't go on from an upgrade that was leaving some rows as they were.
  const resumed = upgrading || !earlier?.only ? earlier : undefined;
  let last = resumed?.after;
  const only = resumed ? resumed.only : upgrading ? sql.fingerprint.changed(stored) : null;
  // A language of the application's own has no version here, and its words go through this package's
  // normalization too, so its rows count as changed.
  const isChanged = (code: string) => only?.has(code) || !PACKAGE_CODES.has(code);
  const started = { sql: write.sql, params: [sql.name, sql.fingerprint.progress(undefined, only) as string] };
  let marked = resumed !== undefined;
  // Rows gone through, and rows rebuilt.
  let count = 0;
  let rebuilt = 0;
  for (;;) {
    const limit = Math.min(batchSize, (maxRows ?? Number.POSITIVE_INFINITY) - count);
    const rows = await (last === undefined ? runner.all(sql.first, [limit]) : runner.all(sql.next, [last, limit]));
    if (!rows.length) break;
    const statements: { sql: string; params: SqlValue[] }[] = rows.flatMap((row) => {
      const recorded = row[sql.languageColumn];
      const codes = typeof recorded === 'string' ? recorded.split(' ').filter(Boolean) : [];
      if (only && !codes.some(isChanged)) return [];
      const rowLanguages = codes.map(byCode);
      const text = sql.columns.map((c) => {
        const v = row[c];
        return typeof v === 'string' ? v : null;
      });
      return [{ sql: sql.update, params: [...sql.values(rowLanguages, text), row.id, recorded, ...sql.columns.map((c) => row[c])] as SqlValue[] }];
    });
    rebuilt += statements.length;
    last = rows[rows.length - 1]?.id as SqlValue;
    const finished = rows.length < limit;
    const progress = sql.fingerprint.progress(last, only);
    if (progress === null && maxRows !== undefined) throw new RangeError(`maxRows needs ids that are numbers or strings, and ${sql.name} has others`);
    // Ids that can't be stored: only that it has started.
    statements.push(finished ? write : progress === null ? started : { sql: write.sql, params: [sql.name, progress] });
    if (runner.batch) await runner.batch(statements);
    else {
      if (!marked) await runner.run(started.sql, started.params);
      marked = true;
      for (const s of statements) await runner.run(s.sql, s.params);
    }
    count += rows.length;
    if (finished) return { rows: rebuilt, more: false };
    if (count === maxRows) return { rows: rebuilt, more: true };
  }
  await runner.run(write.sql, write.params);
  return { rows: rebuilt, more: false };
};

/** Reads the stored fingerprint and, if the status is `stems`, rebuilds the rows that need it. */
export const upgradeWith = async (runner: SqlRunner, sql: RebuildSql, options: RebuildOptions): Promise<UpgradeResult> => {
  const stored = await storedFingerprint(runner, sql);
  const status = sql.fingerprint.status(stored);
  return { status, ...(status === 'stems' ? await rebuildRows(runner, sql, options, stored) : { rows: 0, more: false }) };
};

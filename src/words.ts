import type { TextInput } from './analyzer';
import { type Languages, type MatchOptions, META_TABLE, quote, type SearchTable, type SqlRunner, stopKeys } from './fts5';
import { foldDiacritics, stopWordKey } from './normalize';
import { scan } from './query';

export interface WordListOptions {
  /**
   * The word list's table. Default: the search table's name and `_words`. Its two helper tables
   * add `_fts` and `_vocab`. None of the three may be a table you already have.
   */
  name?: string;
  /**
   * Keep only words that at least this many rows have in the same column. Default 1. On a large
   * table, 2 or 3 makes the list and each lookup two to three times smaller and faster, and was no
   * less accurate on a million passages: the rarest words are mostly typos themselves.
   */
  minRows?: number;
}

export interface CorrectOptions extends MatchOptions {
  /** Look up at most this many words: first those found nowhere, then the rarest. Default 3. */
  maxCorrections?: number;
}

/** One word corrected by {@link WordList.correct}. */
export interface Correction {
  /** The word as typed. */
  readonly word: string;
  /** What replaced it, in lower case. */
  readonly suggestion: string;
}

export interface CorrectedQuery {
  /** The query with the corrections in place: search with it, and show it ("Showing results for …"). */
  readonly query: string;
  /** The words corrected. Empty when nothing was, and then `query` is the input. */
  readonly corrections: readonly Correction[];
}

export interface WordList {
  readonly name: string;
  /** SQL to create the word list's three tables (if they don't exist), after the search table's. Run each in order. */
  createSql(): string[];
  /** SQL to drop them. Run each in order. */
  dropSql(): string[];
  /**
   * Fills the list again from the words in the search table, in one transaction if the runner has
   * `batch`. The list doesn't follow changes to the search table by itself: run this after a bulk
   * load, and then from time to time. Until then new words aren't suggested; words that are gone
   * never are.
   *
   * It reads the whole index. On D1 with a million rows that took 7 seconds, during which D1
   * answered no searches, and it can fail as overloaded: run it at a quiet time, and try again.
   */
  refresh(runner: SqlRunner): Promise<void>;
  /**
   * Replaces the query's words that find nothing in the search table, exactly or through their
   * stems, with the closest word that does, favouring common ones. A word found in fewer than 10
   * rows is replaced too, if the closest word is in at least 100 times as many: it's probably a
   * typo that the table has as well. Takes what `match()` takes: give both the same languages and
   * options.
   *
   * ```ts
   * const { query, corrections } = await words.correct(runner, userInput, spanish);
   * const match = docs.match(query, spanish);
   * if (corrections.length) showMessage(`Showing results for ${query}`); // and offer userInput as typed
   * ```
   *
   * Only plain words of 4 letters or more: never words in a phrase, excluded, being typed
   * (`prefix`) or among the `stopWords`, nor the part of a word before an apostrophe. Words in
   * Chinese, Japanese and Thai, which are written without spaces, are left alone, and so is a query
   * longer than `maxLength`.
   */
  correct(runner: SqlRunner, query: TextInput, languages: Languages, options?: CorrectOptions): Promise<CorrectedQuery>;
}

/** Candidates read per word: the words sharing the most three-letter pieces with it. */
const CANDIDATES = 100;
/**
 * A word found in fewer rows than this is corrected if the suggestion is in at least COMMONER times
 * as many: large tables hold typos of their own. Measured on MIRACL in eight languages
 * (bench/typos): it corrected more typos than correcting only words found nowhere, and changed no
 * more than a few in a thousand correctly spelled queries besides, with no effect on their scores.
 */
const RARE = 10;
const COMMONER = 100;
/** The longest word in the list, in letters. */
const LONGEST = 40;
/** The parts of a word that FTS5 makes tokens of: it splits at apostrophes and joiners. */
const PARTS = /[\p{L}\p{N}\p{M}]+/gu;
/** The parts to correct: not those before an apostrophe (wouldn't, l'avion), which aren't whole words. */
const CORRECTABLE = /[\p{L}\p{N}\p{M}]+(?![\p{L}\p{N}\p{M}'’ʼ‘`´＇])/gu;
/** Only letters: numbers and codes aren't misspelled words. */
const LETTERS = /^\p{L}[\p{L}\p{M}]*$/u;
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const SOFT_HYPHEN = '­';

/** A word as the search table's tokenizer stores it. FTS5 also writes the Greek final sigma as σ. */
const fold = (word: string) => foldDiacritics(word.toLowerCase()).replaceAll('ς', 'σ');

/** How many edits a word of this many letters may be from a suggestion. */
const maxEdits = (length: number) => (length < 4 || length > LONGEST ? 0 : length < 8 ? 1 : 2);

/** The edits between two words: a letter added, left out or changed, or two neighbours swapped. */
export function editDistance(a: readonly string[], b: readonly string[]): number {
  let beforeLast: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const change = (last[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1);
      let d = Math.min((last[j] as number) + 1, (row[j - 1] as number) + 1, change);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, (beforeLast[j - 2] as number) + 1);
      row.push(d);
    }
    beforeLast = last;
    last = row;
  }
  return last[b.length] as number;
}

/** The word's three-letter pieces, as a MATCH expression. The spaces make its first and last letters count. */
const trigrams = (word: string) => {
  const padded = [' ', ...word, ' '];
  const pieces = new Set<string>();
  for (let i = 0; i + 3 <= padded.length; i++) pieces.add(quote(padded.slice(i, i + 3).join('')));
  return [...pieces].join(' OR ');
};

/** An FTS5 table and the tables FTS5 keeps its data in, as SQLite compares names. */
const withShadows = (fts: string) => ['', '_data', '_idx', '_content', '_docsize', '_config'].map((s) => (fts + s).toLowerCase());

/** Runs one SELECT per word, five to a query: D1 and Durable Objects join no more than five. */
const perWord = async (runner: SqlRunner, words: readonly string[], select: (i: number) => string, param: (word: string) => string) => {
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < words.length; i += 5) {
    const some = words.slice(i, i + 5);
    rows.push(...(await runner.all(some.map((_, j) => select(i + j)).join(' UNION ALL '), some.map(param))));
  }
  return rows;
};

/**
 * A list of a search table's own words, to correct typos in queries ("did you mean"). Like
 * {@link defineSearchTable} it works with any SQLite client, through a runner. The search table
 * must use the default tokenizer, or one that folds case and accents as it does.
 *
 * ```ts
 * const words = defineWordList(docs);
 * for (const sql of words.createSql()) await env.DB.exec(sql);
 * await words.refresh(d1Runner(env.DB)); // after loading the rows, and then from time to time
 * ```
 */
export function defineWordList(table: SearchTable, options: WordListOptions = {}): WordList {
  const { name = `${table.name}_words`, minRows = 1 } = options;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new RangeError(`Word list name must be letters, digits and underscores, got "${name}"`);
  if (!Number.isInteger(minRows) || minRows < 1) throw new RangeError(`minRows must be a positive integer, got ${minRows}`);
  const index = `${name}_fts`;
  const vocab = `${name}_vocab`;
  const taken = new Set([...withShadows(table.name), META_TABLE]);
  if ([name.toLowerCase(), vocab.toLowerCase(), ...withShadows(index)].some((t) => taken.has(t))) {
    throw new RangeError(`A word list named "${name}" would use the search table's own tables`);
  }
  const exact = (word: string) => `{${table.columns.join(' ')}} : ${quote(word)}`;

  /** The best suggestion for each of these folded words. */
  const suggest = async (runner: SqlRunner, unknown: readonly string[]) => {
    const letters = unknown.map((w) => [...w]);
    const rows = await perWord(
      runner,
      unknown,
      (i) =>
        `SELECT ${i} AS i, w.word AS word, w.row_count AS n FROM (SELECT rowid AS r FROM ${index} WHERE ${index} MATCH ? ORDER BY rank LIMIT ${CANDIDATES}) JOIN ${name} AS w ON w.id = r`,
      trigrams,
    );
    const best = new Map<string, { word: string; score: number; rows: number }>();
    for (const row of rows) {
      const i = Number(row.i);
      const typed = letters[i] as string[];
      const word = String(row.word);
      const candidate = [...word];
      const limit = maxEdits(typed.length);
      if (Math.abs(candidate.length - typed.length) > limit) continue;
      const edits = editDistance(typed, candidate);
      if (edits === 0 || edits > limit) continue;
      // One edit outweighs a word being 100 times as common. People rarely get the first letter wrong.
      const count = Number(row.n);
      const score = 2 * edits + (candidate[0] === typed[0] ? 0 : 1) - Math.log10(count + 1);
      const now = best.get(unknown[i] as string);
      if (!now || score < now.score || (score === now.score && word < now.word)) best.set(unknown[i] as string, { word, score, rows: count });
    }
    return best;
  };

  /**
   * The suggestions as the table's rows write them: the list has no accents, as FTS5 removes them.
   * A word that no row has any more, since the list was filled, is left out.
   */
  const spell = async (runner: SqlRunner, words: readonly string[]) => {
    const rows = await perWord(
      runner,
      words,
      // "#": a name no text column can have.
      (i) => `SELECT * FROM (SELECT ${i} AS "#", ${table.columns.join(', ')} FROM ${table.name} WHERE ${table.name} MATCH ? LIMIT 1)`,
      exact,
    );
    const spelled = new Map<string, string>();
    for (const row of rows) {
      const word = words[Number(row['#'])] as string;
      const text = table.columns.map((c) => row[c] ?? '').join(' ');
      const found = [...text.normalize('NFC').matchAll(PARTS)].find(([part]) => fold(part) === word);
      spelled.set(word, found ? found[0].toLowerCase() : word);
    }
    return spelled;
  };

  return {
    name,
    createSql: () => [
      `CREATE TABLE IF NOT EXISTS ${name} (id INTEGER PRIMARY KEY, word TEXT NOT NULL, row_count INTEGER NOT NULL)`,
      // Contentless, with positions (FTS5's default detail): without them bm25() finds nothing to count.
      `CREATE VIRTUAL TABLE IF NOT EXISTS ${index} USING fts5(word, content = '', tokenize = 'trigram')`,
      `CREATE VIRTUAL TABLE IF NOT EXISTS ${vocab} USING fts5vocab(${table.name}, 'col')`,
    ],
    dropSql: () => [vocab, index, name].map((t) => `DROP TABLE IF EXISTS ${t}`),
    refresh: async (runner) => {
      const columns = table.columns.map((c) => `'${c}'`).join(', ');
      const statements = [
        // Naming the column makes this fail, not empty the table, if the name is another table's.
        `DELETE FROM ${name} WHERE row_count > 0`,
        `INSERT INTO ${index} (${index}) VALUES ('delete-all')`,
        `INSERT INTO ${name} (word, row_count) SELECT term, max(doc) FROM ${vocab} WHERE col IN (${columns}) AND length(term) BETWEEN 3 AND ${LONGEST} AND term NOT GLOB '*[0-9]*' GROUP BY term HAVING max(doc) >= ${minRows}`,
        `INSERT INTO ${index} (rowid, word) SELECT id, ' ' || word || ' ' FROM ${name}`,
      ].map((sql) => ({ sql, params: [] }));
      if (runner.batch) await runner.batch(statements);
      else for (const s of statements) await runner.run(s.sql, s.params);
    },
    correct: async (runner, query, languages, { maxCorrections = 3, ...options } = {}) => {
      if (!Number.isInteger(maxCorrections) || maxCorrections < 0) {
        throw new RangeError(`maxCorrections must be an integer of 0 or more, got ${maxCorrections}`);
      }
      if (query !== null && query !== undefined && typeof query !== 'string') throw new TypeError(`Expected a string, got ${typeof query}`);
      const { syntax = 'web', prefix = false, maxLength = 1000, stopWords } = options;
      const input = query ?? '';
      const unchanged: CorrectedQuery = { query: input, corrections: [] };
      // match() would cut the query short, and a correction would move the cut.
      if (input.length > maxLength) return unchanged;
      const stop = stopWords?.size ? stopKeys(stopWords) : null;

      // Each plain word's place in the input. Not one still being typed.
      const places = scan(input, syntax).flatMap(({ at, open }) => (at && !(open && prefix) ? [at] : []));
      const keyOf = (word: string, part: string) => `${word} ${part}`;
      const checks = new Map<string, { word: string; part: string }>();
      for (const at of places) {
        const word = input.slice(...at);
        if (word.includes(SOFT_HYPHEN) || NO_SPACES.test(word) || stop?.has(stopWordKey(word))) continue;
        for (const [part] of word.matchAll(CORRECTABLE)) {
          if (LETTERS.test(part) && maxEdits([...fold(part)].length)) checks.set(keyOf(word, part), { word, part });
        }
      }
      const checked = [...checks].slice(0, 32);
      if (!checked.length || !maxCorrections) return unchanged;

      // How many rows match() finds for the word, exactly or through its stems, or its part alone: up to RARE.
      const finds = ({ word, part }: { word: string; part: string }) =>
        [table.match(word, languages, { syntax: 'words' }), `(${exact(part)})`].filter(Boolean).join(' OR ');
      const found = (
        await runner.all(
          `SELECT ${checked.map((_, i) => `(SELECT count(*) FROM (SELECT 1 FROM ${table.name} WHERE ${table.name} MATCH ? LIMIT ${RARE})) AS w${i}`).join(', ')}`,
          checked.map(([, c]) => finds(c)),
        )
      )[0];
      const rare = new Map(
        checked
          .map(([key, { part }], i) => [key, { part: fold(part), rows: Number(found?.[`w${i}`]) }] as const)
          .filter(([, { rows }]) => rows < RARE)
          .sort(([, a], [, b]) => a.rows - b.rows)
          .slice(0, maxCorrections),
      );
      const best = await suggest(runner, [...new Set([...rare.values()].map((r) => r.part))]);
      const unknown = new Map<string, string>();
      for (const [key, { part, rows }] of rare) if ((best.get(part)?.rows ?? 0) >= rows * COMMONER) unknown.set(key, part);
      const spelled = await spell(runner, [...new Set([...best.values()].map((b) => b.word))]);

      let out = '';
      let end = 0;
      let length = input.length;
      const corrections = new Map<string, string>();
      for (const at of places) {
        const word = input.slice(...at);
        const fixed = word.replace(CORRECTABLE, (part) => {
          const suggestion = best.get(unknown.get(keyOf(word, part)) ?? '')?.word;
          return (suggestion && spelled.get(suggestion)) || part;
        });
        // Not past maxLength: match() would cut off the end of the query, and perhaps an exclusion.
        const longer = fixed.length - word.length;
        if (fixed === word || (longer > 0 && length + longer > maxLength)) continue;
        out += input.slice(end, at[0]) + fixed;
        end = at[1];
        length += longer;
        corrections.set(word, fixed);
      }
      return { query: out + input.slice(end), corrections: [...corrections].map(([word, suggestion]) => ({ word, suggestion })) };
    },
  };
}

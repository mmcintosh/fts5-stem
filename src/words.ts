import type { TextInput } from './analyzer';
import { type Languages, type MatchOptions, META_TABLE, quote, type SearchTable, type SqlRunner, stopKeys } from './fts5';
import { foldToken, stopWordKey, UNSPACED } from './normalize';
import { scan } from './query';
import type { Synonyms } from './synonyms';

/** Where {@link defineWordList} keeps its tables, and which words it keeps. */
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

/** How {@link WordList.correct} reads the query and how many words it may correct. */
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

/** What {@link WordList.correct} gives: the corrected query and what changed. */
export interface CorrectedQuery {
  /** The query with the corrections in place: search with it, and show it ("Showing results for …"). */
  readonly query: string;
  /** The words corrected. Empty when nothing was, and then `query` is the input. */
  readonly corrections: readonly Correction[];
}

/**
 * A search table's list of the words in it, from {@link defineWordList}, for correcting typos in
 * searches that find nothing or little.
 */
export interface WordList {
  /** The word list's table. */
  readonly name: string;
  /** SQL to create the word list's three tables (if they don't exist), after the search table's. Run each in order. */
  createSql(): string[];
  /** SQL to drop them. Run each in order. */
  dropSql(): string[];
  /**
   * Brings the list up to date with the words in the search table. The list doesn't follow changes
   * to the search table by itself: run this after a bulk load, and then from time to time. Until
   * then new words aren't suggested; words that are gone never are.
   *
   * It reads the whole index, in steps with a rest after each, so that searches can run in between,
   * and writes only what changed. On D1 a million rows took about 40 seconds. If it fails part way, the list stays usable: run it again.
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
   * (`prefix`), among the `stopWords` or in the `synonyms`, nor the part of a word before an
   * apostrophe. Words in Chinese, Japanese and Thai, which are written without spaces, are left
   * alone, and so is a query longer than `maxLength`.
   */
  correct(runner: SqlRunner, query: TextInput, languages: Languages, options?: CorrectOptions): Promise<CorrectedQuery>;
}

/** In every runtime, but not in the JavaScript standard, so the package's build has no type for it. */
declare const setTimeout: (callback: () => void, ms: number) => unknown;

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
/**
 * Entries of the index's vocabulary that refresh() reads at a time. On D1, which runs one query at a
 * time, searches run between the steps. Also keeps a step's words under D1's 2 MB a value.
 */
const STEP = 25_000;
/** The longest word in the list, in letters. */
const LONGEST = 40;
/** The parts of a word that FTS5 makes tokens of: it splits at apostrophes and joiners. */
const PARTS = /[\p{L}\p{N}\p{M}]+/gu;
/** The parts to correct: not those before an apostrophe (wouldn't, l'avion), which aren't whole words. */
const CORRECTABLE = /[\p{L}\p{N}\p{M}]+(?![\p{L}\p{N}\p{M}'’ʼ‘`´＇])/gu;
/** Only letters: numbers and codes aren't misspelled words. */
const LETTERS = /^\p{L}[\p{L}\p{M}]*$/u;
const SOFT_HYPHEN = '­';

/** A word as the search table's tokenizer stores it. */
const fold = foldToken;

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
      // FTS5 makes one token of a word and the unspaced text it touches (microsoft的): not a word to suggest.
      if (UNSPACED.test(word)) continue;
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
      `CREATE TABLE IF NOT EXISTS ${name} (id INTEGER PRIMARY KEY, word TEXT NOT NULL UNIQUE, row_count INTEGER NOT NULL)`,
      // Contentless, with positions (FTS5's default detail): without them bm25() finds nothing to count.
      `CREATE VIRTUAL TABLE IF NOT EXISTS ${index} USING fts5(word, content = '', tokenize = 'trigram')`,
      `CREATE VIRTUAL TABLE IF NOT EXISTS ${vocab} USING fts5vocab(${table.name}, 'col')`,
    ],
    dropSql: () => [vocab, index, name].map((t) => `DROP TABLE IF EXISTS ${t}`),
    refresh: async (runner) => {
      const columns = table.columns.map((c) => `'${c}'`).join(', ');
      // One pass over the next STEP entries. The vocabulary lists terms in order, once per column.
      const scan = `SELECT count(*) AS n, max(term) AS last, json_group_array(json_array(term, doc)) FILTER (WHERE col IN (${columns}) AND doc >= ${minRows} AND length(term) BETWEEN 3 AND ${LONGEST} AND term NOT GLOB '*[0-9]*') AS found FROM (SELECT term, col, doc FROM ${vocab} WHERE term >= ? ORDER BY term LIMIT ${STEP})`;
      for (let from = '', done = false; !done; ) {
        const started = Date.now();
        const row = (await runner.all(scan, [from]))[0];
        const last = String(row?.last ?? '');
        done = Number(row?.n ?? 0) < STEP;
        // The last term may have more columns to come: leave it for the next step.
        const counts = new Map<string, number>();
        for (const [word, n] of JSON.parse(String(row?.found ?? '[]')) as [string, number][]) {
          if (done || word !== last) counts.set(word, Math.max(n, counts.get(word) ?? 0));
        }
        const list = JSON.stringify([...counts]);
        // Naming row_count makes this fail, not empty the table, if the name is another table's.
        const gone = `FROM ${name} WHERE row_count > 0 AND word >= ?${done ? '' : ' AND word < ?'} AND word NOT IN (SELECT json_extract(value, '$[0]') FROM json_each(?))`;
        const goneParams = [from, ...(done ? [] : [last]), list];
        const changes = [
          { sql: `INSERT INTO ${index} (${index}, rowid, word) SELECT 'delete', id, ' ' || word || ' ' ${gone}`, params: goneParams },
          { sql: `DELETE ${gone}`, params: goneParams },
          {
            sql: `INSERT INTO ${name} (word, row_count) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?) WHERE true ON CONFLICT (word) DO UPDATE SET row_count = excluded.row_count WHERE row_count <> excluded.row_count`,
            params: [list],
          },
          // The words just added: new ids come after those in the index.
          { sql: `INSERT INTO ${index} (rowid, word) SELECT id, ' ' || word || ' ' FROM ${name} WHERE id > coalesce((SELECT rowid FROM ${index} ORDER BY rowid DESC LIMIT 1), 0)`, params: [] },
        ];
        if (runner.batch) await runner.batch(changes);
        else for (const s of changes.slice(1, 3)) await runner.run(s.sql, s.params);
        from = last;
        // Rest as long as the step took: D1 refuses queries after too much work in ten seconds.
        if (!done) await new Promise<void>((resolve) => setTimeout(resolve, Date.now() - started));
      }
      if (runner.batch) return;
      // Without transactions the list and its index could come apart, so fill the index again.
      await runner.run(`INSERT INTO ${index} (${index}) VALUES ('delete-all')`, []);
      await runner.run(`INSERT INTO ${index} (rowid, word) SELECT id, ' ' || word || ' ' FROM ${name}`, []);
    },
    correct: async (runner, query, languages, { maxCorrections = 3, ...options } = {}) => {
      if (!Number.isInteger(maxCorrections) || maxCorrections < 0) {
        throw new RangeError(`maxCorrections must be an integer of 0 or more, got ${maxCorrections}`);
      }
      if (query !== null && query !== undefined && typeof query !== 'string') throw new TypeError(`Expected a string, got ${typeof query}`);
      const { syntax = 'web', prefix = false, maxLength = 1000, stopWords, synonyms } = options;
      const lists = synonyms ? ((Array.isArray(synonyms) ? synonyms : [synonyms]) as readonly Synonyms[]) : [];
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
        if (word.includes(SOFT_HYPHEN) || UNSPACED.test(word) || stop?.has(stopWordKey(word))) continue;
        // A word the synonym list has is meant as typed, even if the table doesn't have it.
        if (lists.some((l) => l.has(word))) continue;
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

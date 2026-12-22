import { createAnalyzer } from './analyzer';
import type { Language } from './language';
import { foldDiacritics, stopWordKey } from './normalize';
import { parseQuery } from './query';

/** Limits for {@link defineSynonyms}. */
export interface SynonymsOptions {
  /**
   * The most synonyms one word, or one multi-word entry, may have. A list that gives any more
   * throws. Each synonym adds the rows it matches to those the search ranks: on a million
   * Wikipedia passages, a two-word search took a median 4 ms, 15 ms with one synonym per word, 52
   * ms with five and 122 ms with ten (synonyms drawn at random from the table's words). Default 10.
   */
  maxSynonyms?: number;
}

/**
 * A synonym list for one language, from {@link defineSynonyms}. Give it to `match()`,
 * `highlighter()` and `correct()` as the `synonyms` option.
 */
export interface Synonyms {
  /** The language the list's words were analyzed in. */
  readonly language: Language;
  /** The most words in an entry that a query can match: a query looks for the longest entries first. */
  readonly longest: number;
  /**
   * The synonyms of a word, or of several words in a row, as `match()` adds them: each one a list of
   * words, several for a phrase. Empty when the list doesn't have them. Words are compared through
   * their stems, ignoring case and accents, so `coches` finds the synonyms of `coche`.
   */
  synonymsOf(words: readonly string[]): readonly (readonly string[])[];
  /** Whether the word is in any entry of the list, on either side of a rule. `correct()` leaves these alone. */
  has(word: string): boolean;
}

/**
 * Reads a synonym list for one language, for {@link MatchOptions.synonyms}. Each rule is a line, in
 * the format Solr and Elasticsearch read:
 *
 * - `coche, auto, automóvil`: each finds the others.
 * - `portátil => laptop, notebook`: portátil finds laptop and notebook, not the other way round.
 *   Several on the left (`a, b => c`) each find what's on the right.
 *
 * An entry of several words is searched as a phrase: with `nyc, nueva york`, a search for nyc finds
 * "Nueva York" too, and a search for nueva york finds nyc. Blank lines and lines starting with `#`
 * are skipped. A search always finds what it would without the list: the words typed are kept, and
 * the synonyms are added to them. Synonyms of synonyms aren't added.
 *
 * ```ts
 * import { defineSynonyms } from 'fts5-stem';
 * import { spanish } from 'fts5-stem/es';
 *
 * const synonyms = defineSynonyms(spanish, ['coche, auto, automóvil', 'portátil => laptop']);
 * const match = docs.match(userInput, spanish, { synonyms });
 * ```
 *
 * Throws a RangeError for a line it can't read, or a word with more than `maxSynonyms` synonyms.
 */
export function defineSynonyms(language: Language, rules: string | readonly string[], options: SynonymsOptions = {}): Synonyms {
  const { maxSynonyms = 10 } = options;
  if (!Number.isInteger(maxSynonyms) || maxSynonyms < 1) {
    throw new RangeError(`maxSynonyms must be a positive integer, got ${maxSynonyms}`);
  }
  const analyzer = createAnalyzer(language, { tag: false });
  // A word as the list compares it: its stem without accents, or for a language written without
  // spaces, the text as typed. The stem of the word without its accents, so that automóvil and
  // automovil, typed either way, are the same word.
  const keyOf = (word: string) => {
    if (language.createSplitter) return stopWordKey(word);
    const stem = analyzer.stemWord(foldDiacritics(word));
    return stopWordKey(stem || word);
  };
  const keysOf = (words: readonly string[]) => words.map(keyOf).join(' ');

  // Each entry's words, as match() reads a query.
  const entry = (text: string, line: string): string[] => {
    const words = parseQuery(text, { syntax: 'words' }).groups.flatMap((g) => g.flatMap((t) => t.words));
    if (!words.length) throw new RangeError(`Synonym rule has an empty entry: ${JSON.stringify(line)}`);
    return words;
  };
  const found = new Map<string, Map<string, readonly string[]>>();
  const known = new Set<string>();
  let longest = 0;
  const add = (from: readonly string[], to: readonly (readonly string[])[]) => {
    const key = keysOf(from);
    longest = Math.max(longest, from.length);
    const out = found.get(key) ?? new Map<string, readonly string[]>();
    for (const words of to) {
      const k = keysOf(words);
      if (k !== key && !out.has(k)) out.set(k, words);
    }
    found.set(key, out);
  };

  const lines = (typeof rules === 'string' ? [rules] : rules).flatMap((r) => {
    if (typeof r !== 'string') throw new TypeError(`Expected synonym rules as strings, got ${typeof r}`);
    return r.split(/\r?\n/);
  });
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const sides = line.split('=>');
    if (sides.length > 2) throw new RangeError(`Synonym rule has more than one =>: ${JSON.stringify(line)}`);
    const [left, right] = sides.map((side) => side.split(',').map((text) => entry(text, line))) as [string[][], string[][] | undefined];
    for (const words of [...left, ...(right ?? [])]) for (const w of words) known.add(keyOf(w));
    if (right) {
      for (const from of left) add(from, right);
    } else {
      if (left.length < 2) throw new RangeError(`Synonym rule needs two entries or more, or =>: ${JSON.stringify(line)}`);
      for (const from of left) add(from, left);
    }
  }
  for (const [key, out] of found) {
    if (out.size > maxSynonyms) {
      throw new RangeError(`"${key}" has ${out.size} synonyms, more than maxSynonyms (${maxSynonyms})`);
    }
  }

  return {
    language,
    longest,
    synonymsOf: (words) => [...(found.get(keysOf(words))?.values() ?? [])],
    has: (word) => known.has(keyOf(word)),
  };
}

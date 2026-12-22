import type { Language, SplitWord } from './language';
import { cleanStem, ELISION, foldDiacritics, MAX_WORD_LENGTH, PRE_NORMALIZE, prepareWord, WORDS } from './normalize';
import { SNOWBALL_VERSION } from './version';

/**
 * The analyzer's version. Store it with your index: when it changes, the stems of some
 * languages may differ, so rebuild the stem columns. To rebuild only the languages that changed, store
 * each one's {@link Analyzer.outputVersion}. It changes with this package's pipeline, with the Snowball release, and with any change to
 * the stemmers ported from Lucene, Wikimedia and Orama.
 * test/golden.test.ts fails if the output changes while this stays the same.
 */
export const ANALYZER_VERSION = `fts5-stem-3+snowball-${SNOWBALL_VERSION}`;

/** Language codes: two or three lowercase letters, as used for stem tags and locale casing. */
const LANGUAGE_CODE = /^[a-z]{2,3}$/;

/** How {@link createAnalyzer} writes stems. */
export interface AnalyzerOptions {
  /**
   * Prefix each stem with the language code (`es` + `noch` = `esnoch`), so stems from different
   * languages never match each other in a shared column. Default true. Turn it off only for an
   * index where every row has the same language.
   */
  tag?: boolean;
}

/** A word in the original text, with its offsets, for highlighting. */
export interface TokenSpan {
  /** The word as it is in the text. */
  readonly text: string;
  /** Where it starts in the text, in UTF-16 code units. */
  readonly start: number;
  /** Where it ends, exclusive. */
  readonly end: number;
}

/** A word's place in the original text and its stem, as the stem column has it. */
export interface StemSpan {
  /** The stem, tagged with the language code unless the analyzer's `tag` is false. */
  readonly stem: string;
  /** Where the word starts in the text, in UTF-16 code units. */
  readonly start: number;
  /** Where it ends, exclusive. */
  readonly end: number;
}

/** Text to analyze. null and undefined (a database NULL) are treated as empty. */
export type TextInput = string | null | undefined;

/**
 * One language's analysis, from {@link createAnalyzer}: the stems a text gives at index time, and
 * the words and stems a query gives. Every search table uses one per language.
 */
export interface Analyzer {
  /** The language it analyzes. */
  readonly language: Language;
  /** {@link ANALYZER_VERSION}. */
  readonly version: string;
  /** The language's {@link Language.outputVersion}: raised whenever this language's stems change. */
  readonly outputVersion: number;
  /**
   * Index time: the text's stems, space-separated, for a stem column. A word with accents also
   * gives the stem of the word without them, where that differs after FTS5's accent folding, so a
   * search typed without accents finds it through its stem too (`también` gives `estambien` and
   * `estambi`, the stem of `tambien`).
   */
  analyzeText(text: TextInput): string;
  /**
   * Query time: the query's stems, in order, without duplicates (also after FTS5's accent
   * folding). Each is one FTS5 token under the tokenizer the README documents.
   */
  analyzeQuery(query: TextInput): string[];
  /**
   * One word's stem, untagged, through the same pipeline as analyzeText. For highlighting:
   * `stemWord(span.text)` for each of {@link Analyzer.tokenSpans} matches the indexed stems.
   * Returns '' for a word that analyzeText would skip.
   */
  stemWord(word: string): string;
  /** The words of the original text with their offsets (for highlighting). */
  tokenSpans(text: TextInput): TokenSpan[];
  /**
   * The words that have a stem, with their offsets and their stems as analyzeText gives them. In a
   * language written without spaces, use this rather than splitting the text a word at a time:
   * where a word ends depends on what's around it.
   */
  stemSpans(text: TextInput): StemSpan[];
}

const asText = (value: TextInput, name: string): string => {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new TypeError(`${name} expects a string, got ${typeof value}`);
  return value;
};

/**
 * An analyzer for one language. Index time and query time must use the same language's analyzer
 * with the same options: that symmetry is what makes stems match.
 *
 * ```ts
 * import { createAnalyzer } from 'fts5-stem';
 * import { spanish } from 'fts5-stem/es';
 * const es = createAnalyzer(spanish);
 * es.analyzeText('Las noches de verano'); // 'eslas esnoch esde esveran'
 * ```
 */
export function createAnalyzer(language: Language, options: AnalyzerOptions = {}): Analyzer {
  if (!LANGUAGE_CODE.test(language.code)) {
    throw new RangeError(`Language code must be two or three lowercase letters, got "${language.code}"`);
  }
  const stemmer = language.createStemmer();
  const tag = options.tag === false ? '' : language.code;
  const elision = ELISION[language.code];
  const preNormalize = PRE_NORMALIZE[language.code];
  const splitter = language.createSplitter?.();

  const stemWord = (word: string): string => {
    if (word.length > MAX_WORD_LENGTH) return '';
    let w = prepareWord(word);
    if (preNormalize) w = preNormalize(w);
    // Locale-aware: Turkish and Azerbaijani lowercase I to dotless ı.
    w = w.toLocaleLowerCase(language.code);
    if (elision) w = w.replace(elision, '');
    return cleanStem(stemmer.stemWord(w));
  };

  /** The text's words: what the language's splitter finds, or else what spaces and punctuation separate. */
  const words = (text: string): SplitWord[] =>
    splitter
      ? splitter(text)
      : [...text.matchAll(WORDS)].map((m) => ({ word: m[0], start: m.index, end: m.index + m[0].length }));

  /** The stems of the text's words, in order; with accentFree, each accented word's extra stem after its own. */
  const stems = function* (text: string, accentFree: boolean): Generator<string> {
    for (const { word } of words(text)) {
      const stem = stemWord(word);
      if (!stem) continue;
      yield tag + stem;
      if (!accentFree) continue;
      const bare = foldDiacritics(word);
      if (bare === word.normalize('NFC')) continue;
      const other = stemWord(bare);
      if (other && foldDiacritics(other) !== foldDiacritics(stem)) yield tag + other;
    }
  };

  return {
    language,
    version: ANALYZER_VERSION,
    outputVersion: language.outputVersion ?? 1,
    analyzeText: (text) => [...stems(asText(text, 'analyzeText'), true)].join(' '),
    analyzeQuery: (query) => {
      // FTS5 folds accents, so stems differing only in accents are the same token: keep the first.
      const seen = new Set<string>();
      const out: string[] = [];
      for (const stem of stems(asText(query, 'analyzeQuery'), false)) {
        const key = foldDiacritics(stem);
        if (!seen.has(key)) {
          seen.add(key);
          out.push(stem);
        }
      }
      return out;
    },
    stemWord,
    tokenSpans: (text) => {
      const s = asText(text, 'tokenSpans');
      return words(s).map(({ start, end }) => ({ text: s.slice(start, end), start, end }));
    },
    stemSpans: (text) =>
      words(asText(text, 'stemSpans')).flatMap(({ word, start, end }) => {
        const stem = stemWord(word);
        return stem ? [{ stem: tag + stem, start, end }] : [];
      }),
  };
}

/**
 * Finds the language for a BCP 47 tag (`pt-BR`, `nb`, `ES`) among the languages you imported,
 * by its primary language subtag or an alias (`hr` and `bs` find Serbian, `ms` Indonesian). Returns
 * undefined when none matches: for a language the package doesn't have, and for legacy or three-letter
 * forms of two-letter codes (`iw`, `spa`, `nob`).
 */
export function findLanguage(tag: string, languages: readonly Language[]): Language | undefined {
  const base = tag.trim().toLowerCase().split(/[-_]/)[0] ?? '';
  // A language's own code first: an alias never hides a language passed with that code.
  return languages.find((l) => l.code === base) ?? languages.find((l) => l.aliases?.includes(base));
}

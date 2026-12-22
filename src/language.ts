/** A stemmer: reduces one lowercase word to its stem. */
export interface Stemmer {
  /** The word's stem; the word itself where there is nothing to remove. */
  stemWord(word: string): string;
}

/**
 * One language: what each per-language entry point (for example `fts5-stem/es`) exports.
 * Pass it to the analyzer; importing it is what puts its stemmer in your bundle.
 *
 * You can write your own. Its code must be two or three lowercase letters, must not start with
 * another code in the same table (`est` next to `es`: `es` + `tar` and `est` + `ar` would give the
 * same tagged stem), and must not be shared with another language in the application, since
 * analyzers are cached by code.
 */
export interface Language {
  /** BCP 47 primary language subtag, and the tag on every stem in this language. */
  readonly code: string;
  /** English name. */
  readonly name: string;
  /**
   * The Snowball algorithm; for a stemmer ported from elsewhere, its source and language (`lucene-bulgarian`,
   * `orama-slovenian`); `Intl.Segmenter` for a language that is split into words instead; or `none` for
   * a language with no stemmer, whose words are searched as they are written.
   */
  readonly algorithm: string;
  /**
   * A whole number, raised whenever this language's stems change in any way, 1 when it isn't given.
   * If you keep stems in a table of your own, store it per language, and index a language's rows
   * again when it differs. The search tables do this themselves for the package's languages
   * ({@link SearchTable.upgrade}); after a change to a language of your own, call `rebuildStems()`
   * with `restart: true`.
   */
  readonly outputVersion?: number;
  /** Other subtags that select this language (Norwegian: nb, nn; Serbian: hr, bs; Indonesian: ms). */
  readonly aliases?: readonly string[];
  /** A new stemmer instance. Instances aren't shared between calls; reuse one where you can. */
  createStemmer(): Stemmer;
  /**
   * For a language written without spaces between words: a new function that splits text into words.
   * The rest have none, and their words are what spaces and punctuation separate.
   */
  createSplitter?(): Splitter;
}

/** A word that a {@link Splitter} found, and where in the text. */
export interface SplitWord {
  /** The word as the stemmer gets it. It may be written differently in the text (ｶﾞ for ガ). */
  readonly word: string;
  /** Where it starts in the text, in UTF-16 code units. */
  readonly start: number;
  /** Where it ends, exclusive. */
  readonly end: number;
}

/** Splits text into its words, in order, without spaces and punctuation. */
export type Splitter = (text: string) => SplitWord[];

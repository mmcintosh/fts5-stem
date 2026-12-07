/** A stemmer: reduces one lowercase word to its stem. */
export interface Stemmer {
  stemWord(word: string): string;
}

/**
 * One language: what each per-language entry point (for example `fts5-stem/es`) exports.
 * Pass it to the analyzer; importing it is what puts its stemmer in your bundle.
 */
export interface Language {
  /** BCP 47 primary language subtag, and the tag on every stem in this language. */
  readonly code: string;
  /** English name. */
  readonly name: string;
  /** The Snowball algorithm. */
  readonly algorithm: string;
  /** Other subtags that select this language (Norwegian: nb, nn). */
  readonly aliases?: readonly string[];
  /** A new stemmer instance. Instances aren't shared between calls; reuse one where you can. */
  createStemmer(): Stemmer;
}

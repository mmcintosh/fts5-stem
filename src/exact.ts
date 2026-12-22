import type { Language, Stemmer } from './language';

/** No stemmer: a word is its own stem. The analyzer has already lowercased and normalized it. */
const same: Stemmer = { stemWord: (word) => word };

/**
 * A language with no stemmer, whose words are searched as they are written. They are still
 * lowercased for the language and normalized, and their stems are the words, tagged as in every language.
 */
export const exactLanguage = (code: string, name: string, outputVersion: number): Language => ({
  code,
  name,
  algorithm: 'none',
  outputVersion,
  createStemmer: () => same,
});

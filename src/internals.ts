/**
 * Pieces of the analyzer's pipeline, for this package's own tools, tests and benchmarks, and for
 * anyone porting it who wants to check each step. Not part of the stable API: any release may
 * change or remove them. Use the root entry point (`fts5-stem`) in applications.
 * @module
 */
export { cleanStem, MAX_WORD_LENGTH, normalizeArabicLetters, normalizeIndic, prepareWord, WORD_PATTERN } from './normalize';

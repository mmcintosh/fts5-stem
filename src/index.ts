/**
 * Multilingual full-text search for SQLite FTS5: the analyzer, the FTS5 search table, query parsing,
 * highlighting, synonyms, typo correction, language picking and rank fusion. This entry point never
 * imports a stemmer: languages come from their own entry points (`fts5-stem/es`), so a bundle holds
 * only the languages it imports. PostgreSQL and MySQL tables are in `fts5-stem/postgres` and
 * `fts5-stem/mysql`.
 * @module
 */
export {
  ANALYZER_VERSION,
  type Analyzer,
  type AnalyzerOptions,
  createAnalyzer,
  findLanguage,
  type StemSpan,
  type TextInput,
  type TokenSpan,
} from './analyzer';
export { pickLanguages, type PickLanguagesOptions } from './detect';
export { type FusedResult, type FuseRankingsOptions, fuseRankings } from './fuse';
export {
  defineSearchTable,
  type IndexStatus,
  type Languages,
  type MatchOptions,
  META_TABLE,
  type RankOptions,
  type RebuildOptions,
  type RebuildResult,
  type SearchTable,
  type SearchTableOptions,
  type SqlRunner,
  type SqlStatement,
  type SqlValue,
  TOKENIZER,
  type UpgradeResult,
} from './fts5';
export { type Highlighter, type HighlightPiece, type HighlightRange, type SnippetOptions, type TextToken, tokenize } from './highlight';
export { LANGUAGE_ALIASES, LANGUAGE_CODES, type LanguageCode } from './codes';
export type { Language, Splitter, SplitWord, Stemmer } from './language';
export { foldDiacritics, foldToken, stopWordKey } from './normalize';
export {
  type D1DatabaseLike,
  type D1StatementLike,
  type DurableObjectStorageLike,
  d1Runner,
  durableObjectRunner,
  type SqliteDatabaseLike,
  sqliteRunner,
} from './runners';
export { type ParsedQuery, type ParseOptions, parseQuery, type QueryTerm } from './query';
export { defineSynonyms, type SynonymsOptions, type Synonyms } from './synonyms';
export { SNOWBALL_VERSION } from './version';
export {
  type CorrectedQuery,
  type Correction,
  type CorrectOptions,
  defineWordList,
  type WordList,
  type WordListOptions,
} from './words';

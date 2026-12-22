// Type-checks the published declarations the way a consumer sees them: through the package name
// and its exports map, under TypeScript 7 and TypeScript 5, with node16 and bundler resolution.
import {
  type Analyzer,
  ANALYZER_VERSION,
  createAnalyzer,
  defineSearchTable,
  defineSynonyms,
  findLanguage,
  type HighlightPiece,
  type Language,
  LANGUAGE_CODES,
  type ParsedQuery,
  parseQuery,
  type SqlRunner,
  sqliteRunner,
  type Synonyms,
  type RebuildResult,
  type UpgradeResult,
} from 'fts5-stem';
import { languages } from 'fts5-stem/all';
import { defineMysqlTable, type MysqlTable, mysqlRunner } from 'fts5-stem/mysql';
import { definePostgresTable, type PostgresTable, postgresRunner } from 'fts5-stem/postgres';
import { spanish } from 'fts5-stem/es';
import { spanishStopWords } from 'fts5-stem/stopwords';

const es: Analyzer = createAnalyzer(spanish, { tag: true });
const stems: string = es.analyzeText('Las noches');
const query: string[] = es.analyzeQuery('noche');
const found: Language | undefined = findLanguage('pt-BR', languages);
const version: string = ANALYZER_VERSION;
const codes: readonly string[] = LANGUAGE_CODES;
const stop: ReadonlySet<string> = spanishStopWords;
const parsed: ParsedQuery = parseQuery('noches -verano', { prefix: true, minPrefixLength: 3 });
const pieces: HighlightPiece[] = defineSearchTable({ name: 'docs', columns: ['body'] })
  .highlighter('noches', spanish, { stopWords: spanishStopWords })
  .snippet('Las noches', [spanish], { maxLength: 100 });
const table = defineSearchTable({ name: 'docs', columns: ['body'] });
const migration: string[] = table.migrationSql();
const runner: SqlRunner = sqliteRunner({ prepare: () => ({ all: () => [], run: () => undefined }), exec: () => undefined });
const upgraded: Promise<UpgradeResult> = table.upgrade(runner, { languages: [spanish] });
const rebuilt: Promise<RebuildResult> = table.rebuildStems(runner, { languages: [spanish], maxRows: 1000 });
const synonyms: Synonyms = defineSynonyms(spanish, ['coche, auto', 'portátil => laptop'], { maxSynonyms: 5 });
const expanded: string | null = table.match('coche', spanish, { synonyms: [synonyms], mode: 'any' });
const alternatives: readonly (readonly string[])[] = synonyms.synonymsOf(['coche']);
const pgTable: PostgresTable = definePostgresTable({ name: 'docs_search', columns: ['title', 'body'], idType: 'uuid' });
const tsquery: string | null = pgTable.match('noches', spanish, { synonyms, stopWords: spanishStopWords });
const pgParams = pgTable.insertParams('3f1c', spanish, ['Título', null]);
const pgRank: string = pgTable.rank({ queryParam: '$2', weights: { title: 5 } });
const pgUpgraded: Promise<UpgradeResult> = pgTable.upgrade(postgresRunner({ query: async () => ({ rows: [] }) }), { languages: [spanish] });
const myTable: MysqlTable = defineMysqlTable({ name: 'docs_search', columns: ['title', 'body'], idType: 'VARCHAR(64)' });
const booleanQuery: string | null = myTable.match('noches', spanish, { synonyms, stopWords: spanishStopWords, mode: 'any' });
const myRank: string = myTable.rank();
const myUpgraded: Promise<UpgradeResult> = myTable.upgrade(mysqlRunner({ query: async () => [[], []] }), { languages: [spanish] });
// @ts-expect-error the id is a SQL value
pgTable.insertParams({ id: 1 }, spanish, ['x', 'y']);
// @ts-expect-error rules are strings
defineSynonyms(spanish, [['coche', 'auto']]);
// @ts-expect-error tag must be a boolean
createAnalyzer(spanish, { tag: 'yes' });
// @ts-expect-error syntax is 'web' or 'words'
parseQuery('x', { syntax: 'google' });
export { alternatives, booleanQuery, codes, expanded, found, migration, myRank, myUpgraded, parsed, pgParams, pgRank, pgUpgraded, pieces, query, rebuilt, stems, stop, tsquery, upgraded, version };

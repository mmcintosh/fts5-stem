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
  type UpgradeResult,
} from 'fts5-stem';
import { languages } from 'fts5-stem/all';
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
  .snippet('Las noches', { length: 100 }, [spanish]);
const table = defineSearchTable({ name: 'docs', columns: ['body'] });
const migration: string[] = table.migrationSql();
const runner: SqlRunner = sqliteRunner({ prepare: () => ({ all: () => [], run: () => undefined }), exec: () => undefined });
const upgraded: Promise<UpgradeResult> = table.upgrade(runner, { languages: [spanish] });
const synonyms: Synonyms = defineSynonyms(spanish, ['coche, auto', 'portátil => laptop'], { maxSynonyms: 5 });
const expanded: string | null = table.match('coche', spanish, { synonyms: [synonyms], mode: 'any' });
const alternatives: readonly (readonly string[])[] = synonyms.synonymsOf(['coche']);
// @ts-expect-error rules are strings
defineSynonyms(spanish, [['coche', 'auto']]);
// @ts-expect-error tag must be a boolean
createAnalyzer(spanish, { tag: 'yes' });
// @ts-expect-error syntax is 'web' or 'words'
parseQuery('x', { syntax: 'google' });
export { alternatives, codes, expanded, found, migration, parsed, pieces, query, stems, stop, upgraded, version };

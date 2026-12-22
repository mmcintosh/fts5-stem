// The same checks as consumer.ts, as CommonJS: resolves the "require" conditions and the .d.cts files.
import {
  type Analyzer,
  ANALYZER_VERSION,
  createAnalyzer,
  defineSearchTable,
  findLanguage,
  type HighlightPiece,
  type Language,
  LANGUAGE_CODES,
  type ParsedQuery,
  parseQuery,
} from 'fts5-stem';
import { languages } from 'fts5-stem/all';
import { defineMysqlTable } from 'fts5-stem/mysql';
import { definePostgresTable } from 'fts5-stem/postgres';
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
const tsquery: string | null = definePostgresTable({ name: 'docs_search', columns: ['body'] }).match('noches', spanish);
const booleanQuery: string | null = defineMysqlTable({ name: 'docs_search', columns: ['body'] }).match('noches', spanish);
// @ts-expect-error tag must be a boolean
createAnalyzer(spanish, { tag: 'yes' });
// @ts-expect-error syntax is 'web' or 'words'
parseQuery('x', { syntax: 'google' });
export { booleanQuery, codes, found, parsed, pieces, query, stems, stop, tsquery, version };

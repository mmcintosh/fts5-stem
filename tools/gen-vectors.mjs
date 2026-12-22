// Writes vectors/vectors.json: inputs and the package's outputs for the whole pipeline, so a port
// to another language (PHP, Python, Go, Rust) can prove it matches exactly. From the
// built package: run `pnpm build` first.
//   node tools/gen-vectors.mjs           write
//   node tools/gen-vectors.mjs --check   fail if the committed file differs
// See vectors/README.md for the format.
import { readFileSync, writeFileSync } from 'node:fs';
import {
  ANALYZER_VERSION,
  createAnalyzer,
  defineSearchTable,
  defineSynonyms,
  findLanguage,
  foldDiacritics,
  parseQuery,
  tokenize,
  SNOWBALL_VERSION,
  stopWordKey,
  TOKENIZER,
} from '../dist/index.js';
import { languages } from '../dist/all.js';
import { defineMysqlTable } from '../dist/mysql.js';
import { definePostgresTable } from '../dist/postgres.js';

const FILE = new URL('../vectors/vectors.json', import.meta.url);
const sample = JSON.parse(readFileSync(new URL('../test/fixtures/snowball-sample.json', import.meta.url), 'utf8'));
// The ported stemmers' fixture: real words (from upstream's tests) first, then random ones.
for (const [key, { words, fuzz }] of Object.entries(JSON.parse(readFileSync(new URL('../test/fixtures/ported-sample.json', import.meta.url), 'utf8')))) {
  sample[key] = [...words, ...fuzz];
}
// The languages with no stemmer: CLDR words, keyed by code (tools/exact-sample.mjs).
Object.assign(sample, JSON.parse(readFileSync(new URL('../test/fixtures/exact-sample.json', import.meta.url), 'utf8')));
const unspaced = JSON.parse(readFileSync(new URL('../test/fixtures/unspaced-sample.json', import.meta.url), 'utf8'));
const lang = (code) => findLanguage(code, languages);

// Every language gets the same edge cases: case, accents (composed and decomposed), apostrophes of
// every kind, joiners, other scripts, numbers, a word too long to stem, and empty input.
const EDGE = [
  '', '   ', 'NOCHE Noche noche', 'había HABÍA habia', 'café café', "l'avion l’avion lʼavion d'été", 'aujourd’hui',
  'İstanbul IŞIK ışık', 'ﬁnancial ﬂow', 'naïve façade', 'e-mail co-op', 'soft­hyphen', 'آئین‌ها و قوانین',
  'كتاب كتابي', 'किताबें पढ़ीं', 'क़िला', 'Москва ёлка', 'Ελληνικά', '東京都に住む', '123 4,5 3.14 2026-12-06', `${'x'.repeat(300)} y`,
];
/** Every 17th fixture word (about 60 per language), and five short sentences made of them. */
const wordsFor = (algorithm) => {
  const words = (sample[algorithm] ?? []).map(([w]) => w).filter((_, i) => i % 17 === 0);
  const sentences = Array.from({ length: 5 }, (_, i) => words.slice(i * 5, i * 5 + 5).join(i % 2 ? ', ' : ' '));
  return [...words, ...words.filter((w) => w.normalize('NFD') !== w).map((w) => w.normalize('NFD')), ...sentences];
};

const analyzer = {};
for (const language of languages) {
  const tagged = createAnalyzer(language);
  const untagged = createAnalyzer(language, { tag: false });
  analyzer[language.code] = [...(unspaced[language.code] ?? wordsFor(language.algorithm === 'none' ? language.code : language.algorithm)), ...EDGE].map((input) => ({
    input,
    analyzeText: tagged.analyzeText(input),
    analyzeQuery: tagged.analyzeQuery(input),
    untagged: untagged.analyzeText(input),
    stemWord: tagged.tokenSpans(input).map((s) => [s.start, s.end, tagged.stemWord(s.text)]),
  }));
}

const fold = EDGE.map((input) => [input, foldDiacritics(input)]);
// Tokens as FTS5 stores them, which PostgreSQL's and MySQL's words must match: the edge cases, and
// the letters FTS5 folds differently from JavaScript's toLowerCase, and characters newer than its
// tables, which it keeps inside a token.
const FOLD_CASES = ['great🤣 day, 20₽ \u2066x\u2069', 'ΟΔΟΣ οδος οδοσ', 'µικρό ϐιβλίο ϑ ϕ ϖ ϰ ϱ ϵ ſ', 'ΠΡΩΤΕΪ́ΝΗ', 'İstanbul ẞ ǅ ﬃ', 'ᲡᲐᲥᲐᲠᲗᲕᲔᲚᲝ ᎠᏍᎦᏯ 𐓀𐓘', "L'été e-mail Ω"];
const tokens = [...EDGE, ...FOLD_CASES].map((input) => [input, tokenize(input).map((t) => [t.start, t.end, t.token])]);
const stopKeys = EDGE.flatMap((s) => s.split(/\s+/)).filter(Boolean).map((w) => [w, stopWordKey(w)]);
// A dynamic import: the lists are read by name, for every language that has one.
const stopLists = Object.entries(await import('../dist/stopwords.js'));
const stopWords = Object.fromEntries(
  languages.flatMap((l) => stopLists.filter(([name]) => name === `${l.name.toLowerCase()}StopWords`).map(([, set]) => [l.code, [...set]])),
);

// Synonym lists, by name, for the queries that use one.
const synonymRules = { es: ['coche, auto, automóvil', 'nyc, nueva york', 'portátil => laptop', 'pan de queso, chipá'] };
const synonymLists = { es: defineSynonyms(lang('es'), synonymRules.es) };

// The table helpers, for a table with two columns.
const docs = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });
const QUERIES = [
  ['noches de verano', ['es'], {}],
  ['noches de verano', ['es'], { stopWords: 'es' }],
  ['noches de verano', ['es'], { mode: 'any', stopWords: 'es' }],
  ['"noches de verano" -invierno playa OR mar', ['es'], {}],
  ['noche OR', ['es'], {}],
  ['-solo -"dos palabras"', ['es'], {}],
  ['noc', ['es'], { prefix: true }],
  ['noches de veran', ['es'], { prefix: true, stopWords: 'es' }],
  ["l'av", ['fr'], { prefix: true }],
  ["l'avion d’été", ['fr'], {}],
  ['habia tambien', ['es'], {}],
  ['Nacht noche', ['de', 'es'], {}],
  ['किताबें पढ़ीं', ['hi'], {}],
  ['آئین‌ها', ['fa'], {}],
  ['IŞIK', ['tr'], {}],
  ['OR noche NEAR( *:^ {body} -"', ['es'], { mode: 'any' }],
  ['"" - " ', ['es'], {}],
  ['noche verano', [], {}],
  ['a b c d e', ['en'], { maxWords: 3 }],
  ['noches "de verano"', ['es'], { syntax: 'words' }],
  ['北京大学 "米兰球员"', ['zh'], {}],
  ['北京大学', ['zh', 'ja'], { mode: 'any' }],
  ['大学 -北京大学', ['zh'], {}],
  ['东京大', ['zh'], { prefix: true }],
  ['นักเรี', ['th'], { prefix: true }],
  ['東京都に住む人', ['ja'], { maxWords: 3 }],
  ['coches en nueva york', ['es'], { synonyms: 'es' }],
  ['nueva york -coche', ['es'], { mode: 'any', synonyms: 'es' }],
  ['pan de queso', ['es'], { stopWords: 'es', synonyms: 'es' }],
  ['portátil OR laptop "auto"', ['es'], { synonyms: 'es' }],
  ['nyc', ['es'], { prefix: true, synonyms: 'es' }],
  // Letters FTS5 folds that toLowerCase doesn't (final sigma, micro sign, ϐ), searched with and without stems.
  ['"οδοσ" µικρό', ['el'], {}],
  ['ΟΔΟΣ βιβλιο', [], {}],
];
const options = (o) => ({
  ...o,
  ...(o.stopWords && { stopWords: new Set(stopWords[o.stopWords]) }),
  ...(o.synonyms && { synonyms: synonymLists[o.synonyms] }),
});
const match = QUERIES.map(([query, codes, o]) => ({
  query,
  languages: codes,
  options: o,
  parsed: parseQuery(query, options(o)),
  match: docs.match(query, codes.map(lang), options(o)),
}));
const TEXTS = [
  ['es', 'Las Noches de verano son largas; había una playa.'],
  ['es', 'Un auto en Nueva York, y pan de queso.'],
  ['fr', "L'avion part aujourd'hui, en été."],
  ['hi', 'मैंने किताबें पढ़ीं'],
  ['zh', '我在北京大学学习，AC米兰有哪些球员？'],
  ['ja', '東京都に住んでいます。'],
  ['th', 'นักเรียนไปโรงเรียน'],
  ['el', 'Η οδος και ο δρόμος, µικρό ϐιβλίο.'],
];
const highlight = QUERIES.flatMap(([query, codes, o]) =>
  TEXTS.filter(([code]) => codes.includes(code)).map(([code, text]) => {
    const marks = docs.highlighter(query, codes.map(lang), options(o));
    return { query, languages: codes, options: o, text, ranges: marks.ranges(text, lang(code)) };
  }),
);
const rows = TEXTS.map(([code, text]) => ({
  language: code,
  values: [text, text.toUpperCase()],
  insertParams: docs.insertParams(1, lang(code), [text, text.toUpperCase()]),
}));

// The PostgreSQL table, with the same columns, rows and queries.
const pgDocs = definePostgresTable({ name: 'docs_search', columns: ['title', 'body'] });
const postgres = {
  definition: { name: pgDocs.name, columns: pgDocs.columns },
  createSql: pgDocs.createSql(),
  migrationSql: pgDocs.migrationSql(),
  insertSql: pgDocs.insertSql(),
  deleteSql: pgDocs.deleteSql(),
  fingerprint: pgDocs.fingerprint,
  rank: [pgDocs.rank(), pgDocs.rank({ queryParam: '$2', weights: { title: 5 }, stemWeight: 2, normalization: 1 })],
  rows: TEXTS.map(([code, text]) => ({
    language: code,
    values: [text, text.toUpperCase()],
    insertParams: pgDocs.insertParams(1, lang(code), [text, text.toUpperCase()]),
  })),
  match: QUERIES.map(([query, codes, o]) => ({ query, languages: codes, options: o, match: pgDocs.match(query, codes.map(lang), options(o)) })),
};

// The MySQL table, with the same columns, rows and queries.
const myDocs = defineMysqlTable({ name: 'docs_search', columns: ['title', 'body'] });
const mysql = {
  definition: { name: myDocs.name, columns: myDocs.columns },
  createSql: myDocs.createSql(),
  migrationSql: myDocs.migrationSql(),
  insertSql: myDocs.insertSql(),
  deleteSql: myDocs.deleteSql(),
  matchSql: myDocs.matchSql(),
  fingerprint: myDocs.fingerprint,
  rows: TEXTS.map(([code, text]) => ({
    language: code,
    values: [text, text.toUpperCase()],
    insertParams: myDocs.insertParams(1, lang(code), [text, text.toUpperCase()]),
  })),
  match: QUERIES.map(([query, codes, o]) => ({ query, languages: codes, options: o, match: myDocs.match(query, codes.map(lang), options(o)) })),
};

const vectors = {
  about: 'Inputs and fts5-stem outputs, for ports to prove they match exactly. Format: vectors/README.md.',
  analyzerVersion: ANALYZER_VERSION,
  snowballVersion: SNOWBALL_VERSION,
  tokenizer: TOKENIZER,
  analyzer,
  foldDiacritics: fold,
  tokenize: tokens,
  stopWordKey: stopKeys,
  stopWords,
  synonyms: synonymRules,
  table: {
    definition: { name: docs.name, columns: docs.columns },
    createSql: docs.createSql(),
    migrationSql: docs.migrationSql(),
    insertSql: docs.insertSql(),
    deleteSql: docs.deleteSql(),
    fingerprint: docs.fingerprint,
    rank: [docs.rank(), docs.rank({ weights: { title: 5 }, stemWeight: 2 })],
    rows,
    match,
    highlight,
  },
  postgres,
  mysql,
};
const text = `${JSON.stringify(vectors, null, 1)}\n`;
if (process.argv.includes('--check')) {
  let committed = '';
  try {
    committed = readFileSync(FILE, 'utf8');
  } catch {}
  if (committed !== text) {
    console.error('vectors/vectors.json is out of date: run pnpm build && pnpm vectors');
    process.exit(1);
  }
  console.log('vectors/vectors.json is current');
} else {
  writeFileSync(FILE, text);
  console.log(`wrote vectors/vectors.json, ${(text.length / 1024).toFixed(0)} KB`);
}

# Test vectors

`vectors.json` holds inputs and this package's outputs for the whole pipeline. It lets a port to another language, such as PHP, Python, Go or Rust, prove that it produces exactly the same stems and queries. Snowball generates its stemmers for all of those languages, so a port needs only this package's own steps around them. The eight ported stemmers (`src/ported/`) would need porting too, or Lucene's, Wikimedia's or Orama's own code, which they follow exactly. An index built by one implementation then answers queries built by another.

`tools/gen-vectors.mjs` writes the file from the built package (`pnpm build && pnpm vectors`). CI fails if it's out of date (`pnpm vectors:check`), so the file always matches the code. When the analyzer's output changes, `analyzerVersion` changes with it.

## Format

- **`analyzerVersion`, `snowballVersion`, `tokenizer`**: what the vectors were made with. A port should check the Snowball version of its own stemmers.
- **`analyzer`**: per language code, a list of cases. Each has:
  - `input`;
  - `analyzeText`, with language tags (the stem column's value);
  - `analyzeQuery`, the query's stems;
  - `untagged`, `analyzeText` with `tag: false`;
  - `stemWord`: each word of the input as `[start, end, stem]`, offsets in UTF-16 code units, as `tokenSpans` gives them.

  The inputs are about 60 words from Snowball's own test vocabulary for the language (for the eight languages with a stemmer ported from Lucene, Wikimedia or Orama, from `test/fixtures/ported-sample.json`: words from upstream's tests, and random words; for the twelve with no stemmer, from `test/fixtures/exact-sample.json`: month, weekday, country and language names from Unicode CLDR), their decomposed (NFD) forms where those differ, five short sentences, and the same edge cases for every language: case, accents, every kind of apostrophe, joiners, other scripts, numbers, a word too long to stem, and empty input. For Chinese, Japanese and Thai they are ten sentences each, and the same edge cases. Those three are split into words by ICU's dictionaries (`Intl.Segmenter` in JavaScript), so a port needs ICU too, and another ICU version may split a rare word differently.
- **`foldDiacritics`**: `[input, output]` pairs, FTS5's accent folding as the package reproduces it.
- **`tokenize`**: `[input, tokens]`, each token as `[start, end, token]`: the tokens FTS5 finds in the text, folded as FTS5 stores them (`foldToken()`). PostgreSQL's and MySQL's words are written this way. The cases include the letters FTS5 folds differently from a plain lowercase: Greek final sigma, the micro sign, the long s and the Greek symbol forms, which it folds, and capitals newer than Unicode 6.1, such as Georgian Mtavruli, Cherokee and Osage, which it leaves as they are. FTS5 also keeps any character newer than its Unicode 6.1 tables inside a token, such as 🤣 or ₽, where a tokenizer that splits on everything but letters, numbers and marks would split.
- **`stopWordKey`**: `[word, key]` pairs, how stop words are compared.
- **`stopWords`**: each list, by language code, as `fts5-stem/stopwords` exports it.
- **`synonyms`**: synonym rules, by name, as `defineSynonyms()` reads them, in the language of the same code.
- **`table`**: the helpers, for `defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] })`:
  - `createSql`, `migrationSql`, `insertSql`, `deleteSql`, `fingerprint`;
  - `rank`: the default, then `{ weights: { title: 5 }, stemWeight: 2 }`;
  - `rows`: for a row's languages and values, the parameters `insertParams` gives (with rowid 1);
  - `match`: a query, its language codes and options, what `parseQuery` reads, and the MATCH expression (null when there is nothing to search for). An option `stopWords: "es"` means the `es` list in `stopWords`, and `synonyms: "es"` the `es` rules in `synonyms`;
  - `highlight`: a query, its languages and options, a row's text (one case for each sample text in one of the query's languages, read as a row in that language), and the ranges `highlighter().ranges()` marks, in UTF-16 code units.

- **`postgres`**: the same for `definePostgresTable({ name: 'docs_search', columns: ['title', 'body'] })` from `fts5-stem/postgres`:
  - `createSql`, `migrationSql`, `insertSql`, `deleteSql`, `fingerprint`;
  - `rank`: the default, then `{ queryParam: '$2', weights: { title: 5 }, stemWeight: 2, normalization: 1 }`;
  - `rows`: the parameters `insertParams` gives (with id 1), the last of them the tsvector as text;
  - `match`: the same queries and options as `table.match`, and the tsquery as text (null when there is nothing to search for). The highlighter is the same as the FTS5 table's.

- **`mysql`**: the same for `defineMysqlTable({ name: 'docs_search', columns: ['title', 'body'] })` from `fts5-stem/mysql`:
  - `createSql`, `migrationSql`, `insertSql`, `deleteSql`, `matchSql`, `fingerprint` (`rank()` is the same as `matchSql()`);
  - `rows`: the parameters `insertParams` gives (with id 1), the last of them the search text;
  - `match`: the same queries and options, and the boolean mode query (null when there is nothing to search for).

Offsets are in UTF-16 code units, as JavaScript strings count them. A port in a language that counts bytes or code points converts them.

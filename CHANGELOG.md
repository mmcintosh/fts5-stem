# Changelog

## Unreleased

- **A playground**, in [examples/playground](examples/playground): a page that searches 140 illustrated postcards in all 61 languages, with SQLite and this package running in the browser, and shows why each card matched. The page, and what each card says, can be read in 12 languages. The package itself is unchanged.

## 0.1.0-alpha.9 (2026-12-21)

- **A rebuild can stop and go on.** `upgrade()` and `rebuildStems()`, on all three tables, record how far they got with each batch, so a call that is cut short (a query limit, a crash, a deploy) is taken up by the next one instead of starting over. The new `maxRows` stops a call after that many rows, and `more` in the result says there is more to do, so a Worker can rebuild a table of any size over several requests; [docs/migrations.md](docs/migrations.md#large-tables) has an example. `restart: true` starts from the first row.
- **An upgrade rebuilds only the languages that changed.** Each language has an `outputVersion`, a whole number raised whenever its stems change, and `upgrade()` rewrites only the rows in languages whose number differs from when the table was built. All are 1 in this release, and fingerprints already recorded stay current: nothing needs rebuilding. Rows in a language of your own are always rebuilt when the analyzer version changes. If you use the analyzer with a table of your own, store `createAnalyzer(language).outputVersion` per language, and index a language's rows again when it differs. The tests require the number to be raised when a language's stems, or its stemmer's code, change.
- **Fixed: a row changed during a rebuild could be left with its old text's stems.** `upgrade()` and `rebuildStems()` read a batch of rows and then write their stems. A row that the application changed in between got the stems of the text it no longer had. A row is now updated only if it still has the text and languages it was read with.
- **Fixed: a rebuild cut short could go unnoticed.** Nothing recorded that one had begun, so if it failed and the earlier version of the package was put back, that version could report the table as `current` with some new stems in it. The start is now recorded before any row changes, or together with the first rows.
- **Changed:** `rebuildStems()` throws when `status()` is `table`. It used to record the new fingerprint, which hid that the table needs to be created again.
- **Changed:** `rebuildStems()` returns `{ rows, more }`, where it returned the number of rows. `upgrade()`'s result gains `more`.
- **PostgreSQL ranking measured in German and French** too, on MIRACL: see [bench/postgres](bench/postgres).

## 0.1.0-alpha.8 (2026-12-21)

- **Existing PostgreSQL and MySQL tables need `upgrade()`**, which rebuilds their search column in place; FTS5 tables are unchanged. The reason: PostgreSQL and MySQL now find the rows FTS5 finds, in every letter. Their words were folded with JavaScript's `toLowerCase()`, which differs from FTS5's folding for 428 letters: FTS5 also folds the Greek final sigma, the micro sign, the long s and the Greek symbol forms (`ς` to `σ`, `µ` to `μ`), and it leaves capitals added to Unicode after 6.1 as they are (Cherokee, Georgian Mtavruli and others). So a quoted Greek phrase, or a search with no language, could miss rows FTS5 found: `"οδος"` didn't find `οδοσ`. The new `foldToken()` folds as FTS5 does, checked against SQLite for every code point and for the Latin and Greek letters up to U+03FF followed by each mark from U+0300 to U+036F (`Ϊ́` stays `ϊ`, where it used to become `ΐ`). Words are also split where FTS5 splits them: a character newer than FTS5's Unicode 6.1 tables, such as 🤣 or ₽, stays inside its word, where PostgreSQL and MySQL used to split on it, so `great🤣` was found by a search for `great`. `tokenize()` gives a text's tokens split and folded so, with their places; PostgreSQL, MySQL, highlighting and typo correction all use them. The tsvector and search text change form, so `status()` says `stems` for those tables until then.

- **Renamed and reshaped, ahead of a beta.** The API was reviewed as a whole, and the names and shapes below changed so they're consistent across the three engines. Calls in the old form fail to compile in TypeScript. From JavaScript, the old `snippet()` calls and the old PostgreSQL option names throw a `TypeError` that says what to write.

  | Before | Now |
  |---|---|
  | `marks.snippet(text, options, languages)` | `marks.snippet(text, languages, options)`, as `ranges()` and `pieces()` take them; `undefined` for the query's languages |
  | `SnippetOptions.length` | `maxLength` |
  | `readFingerprint()`, `writeFingerprint()` | `readFingerprintSql()`, `writeFingerprintSql()`, returning the new `SqlStatement` type |
  | PostgreSQL `vectorColumn` option and property | `searchColumn`, as on MySQL. The rename itself asks nothing of existing tables |
  | PostgreSQL `vector()` | `searchVector()` |
  | PostgreSQL `rank({ query: '$2' })` | `rank({ queryParam: '$2' })` |
  | `SynonymOptions` | `SynonymsOptions`; `fuseRankings()`'s options, new in this release, are `FuseRankingsOptions` |
  | `prepareWord`, `cleanStem`, `normalizeArabicLetters`, `normalizeIndic`, `WORD_PATTERN`, `MAX_WORD_LENGTH` from `fts5-stem` | from `fts5-stem/internals`, for this package's tools and for ports: any release may change it |
  | `rank({ weights: { titel: 5 } })`, a name that isn't a column | throws a `RangeError` on the FTS5 and PostgreSQL tables, which used to ignore it, as `defineMysqlTable()`'s `weights` already did; TypeScript catches it on all three |

  New: `deleteSql()` on all three tables, and the FTS5 table's `insertSql()` replaces a row whose rowid is there already, as PostgreSQL's and MySQL's do (it used to fail with a constraint error). `matchSql()` and `orderBySql()` on all three tables. `orderBySql()` is `rank()` with its direction (`ASC` for FTS5's bm25, `DESC` for the others), so a query moved between engines can't come out reversed. The tables are generic on their column names. `insertParams()` on PostgreSQL and MySQL no longer accepts `null` as the id in its types, the tables copy the columns they are given, and `UpgradeResult` is read-only. Every export has a doc comment, and every entry point a module doc. The test vectors gain `tokenize`: tokens folded as FTS5 stores them, which a port's PostgreSQL or MySQL words must match. `package.json` says Node 22 or later.

- **Fixed: dropping a table and migrating again left it reported as needing a new table.** `dropSql()`, on all three tables, now also deletes the table's recorded fingerprint, so the new migration records its own. Following docs/migrations.md after a change of columns or tokenizer used to leave `status()` and `upgrade()` at `table` for good. `dropSql()` now returns a list of statements, as `migrationSql()` does, instead of one: run each in order.
- **Hybrid search**: `fuseRankings()` merges ranked lists of ids, such as an FTS5 search's rowids and a vector index's matches, by reciprocal rank fusion, with `k` (default 60), a weight per list and a `limit`. Measured on MIRACL in Spanish, German and French with `bge-m3` through Workers AI ([bench/hybrid](bench/hybrid)): with the keyword list weighing 0.25 and k 10, merging beat vector search alone by 0.009 to 0.016 nDCG@10 in three of six tests and didn't differ significantly in the others; at the defaults, it did worse in four. The README gives the numbers and recommends that setting.

- **Sixteen more languages.** Slovak (`sk`) has a stemmer ported from Wikimedia's search (`SlovakStemmer`, Apache-2.0, with Slovak suffixes from stemm-sk under the MIT License, whose notice `dist/NOTICE` carries), checked against Wikimedia's own code and passing its unit tests. In running Slovak text it joins a word's forms with F1 83.2, against 78.7 for the first five letters ([bench/stemmers](bench/stemmers)). Croatian and Bosnian use Snowball's Serbian stemmer, and Malay the Indonesian one: `findLanguage()` and `pickLanguages()` read `hr`, `bs` and `ms` as Serbian and Indonesian, whose stems they share. Measured in [bench/stemmers](bench/stemmers), the Serbian stemmer joins a word's forms in running Croatian text about as well as in Serbian (F1 89.8 against 91.1), and the Indonesian one scores 88.5 on a list of Malay and Indonesian forms, against 79.4 for no stemming. Twelve languages with no stemmer yet are searched as written, with their own entry points: Afrikaans (`af`), Azerbaijani (`az`), Belarusian (`be`), Georgian (`ka`), Icelandic (`is`), Kazakh (`kk`), Luxembourgish (`lb`), Macedonian (`mk`), Maltese (`mt`), Swahili (`sw`), Tagalog (`tl`) and Welsh (`cy`). Their `algorithm` is `none`. Existing indexes stay current: nothing changes for the languages there were.

## 0.1.0-alpha.7 (2026-12-20)

The analyzer and the search tables are unchanged, so an existing index stays current.

- **JSR**: the package is also on [JSR](https://jsr.io/@mmcintosh/fts5-stem) as `@mmcintosh/fts5-stem`, for Deno and Bun, published as TypeScript source from the same release workflow as npm, with provenance. Each release is installed back from JSR with Deno and Bun and checked against the npm build in every language. `WORD_PATTERN` is now declared as a `RegExp`, as JSR requires of exported values; it was one already.

## 0.1.0-alpha.6 (2026-12-19)

The analyzer and the search table are unchanged, so an existing index stays current.

- **Synonyms**: `defineSynonyms()` reads a synonym list for one language, in the format Solr and Elasticsearch read (`coche, auto, automóvil` and `portátil => laptop`), and `match()`, `highlighter()` and `correct()` take it as the `synonyms` option. Words are compared through their stems, an entry of several words is searched as a phrase, and a search never finds less than without the list. Each synonym costs a search some time: on a million passages, a two-word search went from a median 4 ms to 15 ms with one synonym per word, and 122 ms with ten.

- **PostgreSQL**: `fts5-stem/postgres` has `definePostgresTable()`, the search table's counterpart for PostgreSQL 14 and later. The package writes each row's words and stems into a `tsvector` and each query into a `tsquery` itself, so PostgreSQL's parser and the database's locale play no part. It takes the same options as the FTS5 table's `match()` and `highlighter()`, and a fuzz test checks that it finds the same rows as FTS5. It has `rank()`, with PostgreSQL's `ts_rank`, which orders results less well than FTS5's `bm25` (nDCG@10 0.453 against 0.576 on Spanish MIRACL questions; see bench/postgres), `upgrade()` and `rebuildStems()`, and `postgresRunner()` for node-postgres and PGlite. CI runs it on PostgreSQL 14 and 19 and on PGlite. Typo correction is FTS5 only for now.

- **MySQL and MariaDB**: `fts5-stem/mysql` has `defineMysqlTable()`, the search table's counterpart for MySQL 8.4 and later and MariaDB 10.11 and later, with InnoDB's FULLTEXT index. The package writes each row's words and stems as text InnoDB's parser keeps whole (writing out every character it would split words on), and each query in boolean mode, so its parser, stop words and collation play no part. It takes the same options as the FTS5 table's `match()` and `highlighter()`, and a fuzz test checks that it finds the same rows as FTS5, except that a phrase ending in a prefix finds its words anywhere in the row. InnoDB has no column weights, so the `weights` option writes a column more than once. `rank()` is InnoDB's relevance, which orders results less well than FTS5's `bm25` (nDCG@10 0.437 against 0.576 on Spanish MIRACL questions, with the title written 3 times; see bench/mysql). It has `upgrade()` and `rebuildStems()`, and `mysqlRunner()` for mysql2. CI runs it on MySQL 8.4 and MariaDB 10.11 and 11.8. Typo correction is FTS5 only for now.

## 0.1.0-alpha.5 (2026-12-18)

Existing indexes stay current: nothing changes for the 35 languages there were.

- **Seven more languages**, which Snowball doesn't cover: Albanian (`sq`), Bengali (`bn`), Bulgarian (`bg`), Galician (`gl`), Latvian (`lv`) and Telugu (`te`), with stemmers ported from Apache Lucene, and Slovenian (`sl`), from Orama. Albanian and Slovenian are in no upstream release yet. Each port is checked against upstream's own code, and the Lucene ports pass Lucene's unit tests for them. On MIRACL questions, nDCG@10 rises over exact words alone from 0.418 to 0.469 in Bengali and 0.428 to 0.455 in Telugu. [bench/stemmers](bench/stemmers) gives each one's source, licence, tests and scores. The ports are under the Apache License 2.0; `dist/` ships the licence and a NOTICE.

- **Chinese, Japanese and Thai** (`fts5-stem/zh`, `fts5-stem/ja`, `fts5-stem/th`), which are written without spaces. Their text is split into words with the runtime's `Intl.Segmenter`, and the words are indexed, searched and highlighted as stems are in other languages. On MIRACL questions, nDCG@10 rises from 0.002 to 0.290 in Chinese, 0.080 to 0.453 in Japanese and 0.183 to 0.474 in Thai.
- `Analyzer.stemSpans()` gives each word's stem with its place in the text.
- The highlighter joins marks that touch, and when a word is being typed in unspaced text, marks what was typed rather than the whole stretch.

## 0.1.0-alpha.4 (2026-12-16)

The analyzer and the search table are unchanged since 0.1.0-alpha.3, so an existing index stays current.

- **Typo correction**: `defineWordList()` keeps a list of a search table's own words, in three tables of its own, and `correct()` replaces a query's misspelled words with the closest of them. No SQLite extension is needed. [bench/typos](bench/typos) measures it in eight languages: with one typo per question, nDCG@10 falls from 0.407 to 0.258, and correcting brings it back to 0.357. On D1 with a million passages, correcting a question takes a median 20 ms, and `refresh()` updates the list in steps, while searches carry on ([bench/d1-speed](bench/d1-speed)).

## 0.1.0-alpha.3 (2026-12-15)

The analyzer and the table are unchanged since 0.1.0-alpha.2, so an existing index stays current.

- **`pickLanguages()`** chooses the languages to index a row or search a query in, from a language detector's scores: the best one if it's clearly ahead, or else all of yours, or a fallback you give. The package has no detector; the README shows it with ELD. [bench/detect](bench/detect) measures it against knowing the language and against searching every language.
- **Measured in six more languages** on MIRACL: at the default weights, nDCG@10 rises over exact words alone by 12.7% in German, 12.3% in Arabic, 9.2% in Finnish, 8.0% in Indonesian and 5.5% in English. Persian doesn't gain measurably. Leaving stop words out lowers scores in Arabic, as in Hindi.

## 0.1.0-alpha.2 (2026-12-06)

- **Migrations**: `migrationSql()` gives the table as a migration, as literal SQL. [docs/migrations.md](docs/migrations.md) shows it with Wrangler (D1), Drizzle, Kysely and Durable Objects, each tested, and that `drizzle-kit push` drops the search table unless `tablesFilter` excludes it.
- **`upgrade()`** reads the stored fingerprint and rebuilds stale stems in place, for after an upgrade of this package.
- **Runners** for `rebuildStems()` and `upgrade()`: `d1Runner`, `durableObjectRunner`, and `sqliteRunner` for `node:sqlite`, `better-sqlite3` and `bun:sqlite`.
- Releases are staged on npm, approved with 2FA, and carry a signed build provenance.

## 0.1.0-alpha.1 (2026-12-06)

The first release, as an alpha: the API may still change before 1.0.

- **35 languages** from official Snowball 3.2.1, generated from upstream source and verified word for word against upstream's test vocabularies. One entry point per language (`fts5-stem/es`), ESM and CommonJS, with TypeScript types.
- **The analyzer**: normalization (NFC, apostrophes, Arabic letters from Persian and Urdu keyboards, the Hindi and Nepali nukta), elision for French, Italian and Catalan, stemming, and language-tagged stems. A word with accents is also indexed with the stem of the word without them, so searches typed without accents find it.
- **FTS5 table helpers** (`defineSearchTable`): the schema, with the tokenizer that keeps Indic and Thai words whole, insert parameters, `rank()` with stems weighted 4 times exact words by default, a fingerprint to detect a stale index, and `rebuildStems()` to fix one in place.
- **`match()`** turns what people type into a safe MATCH expression: phrases, exclusions, `OR`, search as you type (`prefix`), "all words" or "any word", several languages, and opt-in stop words (lists for 20 languages in `fts5-stem/stopwords`).
- **`highlighter()`** marks what a query matched, through stems and accents, with snippets.
- **Tested** in Node 22, 24 and 26 (`node:sqlite` and `better-sqlite3`), Bun, Deno, workerd (D1 and Durable Object SQLite), a browser (SQLite's WebAssembly build), and against real D1.
- **Measured** on MIRACL in Spanish, French and Hindi (11 to 15% better nDCG@10 than exact words alone), and for speed on D1 with a million passages. The harnesses and results are in `bench/`.
- **Test vectors** for ports to other languages, in `vectors/`.

# What stays the same between releases

fts5-stem keeps data in your database: stems, a fingerprint, and SQL in your migration files. So a release can break you in two ways: by changing the API, or by changing what is stored. This page says which releases may do each.

## Before 1.0

Until 1.0, any release may change the API. Each change is listed in [CHANGELOG.md](../CHANGELOG.md), with what to write instead. The rules below for stored data already hold: no release asks you to rebuild without saying so first in its changelog entry, and `upgrade()` does the rebuilding.

## From 1.0

Releases follow [semantic versioning](https://semver.org) for:

- everything exported from `fts5-stem`, `fts5-stem/all`, `fts5-stem/stopwords`, `fts5-stem/postgres`, `fts5-stem/mysql` and the language entry points (`fts5-stem/es`), with their TypeScript types;
- the classes of the errors thrown (`RangeError`, `TypeError`);
- the data the package stores, as below.

They don't cover:

- `fts5-stem/internals`. It holds pieces of the analyzer's pipeline for this package's own tools and for ports, and any release may change them;
- imports of files inside the package, other than its entry points;
- the text of error messages;
- the text `match()` returns. Run it, don't store it: a later release may write the same query differently;
- `Language.algorithm`, which names the stemmer for people to read.

## Stored data

### Stems: `ANALYZER_VERSION`

Each table records the analyzer that wrote its stems, in its fingerprint. A release that changes the stems of any word changes `ANALYZER_VERSION`. Examples are a fix to a stemmer, a new Snowball version, or a change to how words are split or folded. Such a release:

- is a minor release or a major one, never a patch;
- says so at the top of its changelog entry;
- leaves existing tables working. `status()` says `stems`, and `upgrade()` rebuilds the stems in place, in batches. Until then, searches still run; only the words whose stems (or, on PostgreSQL and MySQL, whose folding) changed can be missed.

PostgreSQL's tsvector and MySQL's search text have their own forms in the fingerprint, under the same rules. Adding a language changes nothing stored: rows in the other languages keep their stems.

Compare `ANALYZER_VERSION` for equality only. Its format may change.

### Chinese, Japanese and Thai

These are split into words by the runtime's `Intl.Segmenter`. Its dictionaries come with the runtime, so a Node, Bun, Deno or browser upgrade can split some words differently, whatever `ANALYZER_VERSION` says. Run `rebuildStems()` after upgrading the runtime if those languages matter to you.

### Tables: a new table only in a major release

A change that needs the table dropped and created again is made only in a major release. `status()` reports it as `table`. These would need it:

- the stem tag: the language code, then the stem, with nothing between them (`es` + `noch` = `esnoch`);
- `TOKENIZER`, the FTS5 tokenizer the tables are created with;
- `fts5_stem_meta`, the table that holds fingerprints: its name, its columns and the fingerprint's format;
- the word list's three tables;
- the part of the fingerprint that describes the table: its columns, tokenizer and options. A release won't add an entry there before a major one, because a table that doesn't have the entry would read as `table`.

### Migrations

`migrationSql()` gives SQL that you keep in migration files and run once. A release never needs a migration you have already run to be edited or run again: when a table needs changing, it says so through `status()`.

## Custom languages

A `Language` object of your own works like the ones the package ships, if:

- its code is two or three lowercase letters;
- its code doesn't start with another language's code in the same table, such as `est` next to `es`, so the tags of their stems can't run together (`es` + `tar` and `est` + `ar`);
- no other language in your application has the same code. Analyzers are cached by code, so two languages with one code share the first one made.

## Runtimes

Node 22 or later, Bun, Deno, Cloudflare Workers, and browsers with ES2022 and, for Chinese, Japanese and Thai, `Intl.Segmenter`. The types are checked with TypeScript 5.9 and 7. Databases: SQLite with FTS5 (3.38 or later for word lists), PostgreSQL 14 or later, MySQL 8.4 or later, and MariaDB 10.11 or later. From 1.0, raising one of these minimums is a major release.

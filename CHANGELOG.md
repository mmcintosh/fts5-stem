# Changelog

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

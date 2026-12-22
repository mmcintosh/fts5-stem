# fts5-stem

Multilingual stemming for SQLite FTS5, including Cloudflare D1 and Durable Object SQLite, which have no Snowball tokenizer and can't load extensions. Stemming happens in your code. When you index a row, its text is stemmed in the row's language; when you query, the search terms are stemmed in the searcher's language; FTS5 matches the two. Chinese, Japanese and Thai, which are written without spaces, are split into words instead. The stemmers are the official [Snowball](https://snowballstem.org) algorithms, generated from upstream source and verified word for word against upstream's test vocabularies, and for eight languages Snowball doesn't cover, stemmers ported from Apache Lucene, Wikimedia and Orama and checked against upstream's own code. The same search, with the same rows found, also runs on [PostgreSQL](#postgresql), [MySQL and MariaDB](#mysql-and-mariadb). The package is plain JavaScript with no native code and no runtime dependencies.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Snowball](https://img.shields.io/badge/Snowball-3.2.1-informational)](https://snowballstem.org)
[![Languages](https://img.shields.io/badge/languages-61-informational)](#languages)

> **Alpha.** The API may still change before 1.0 (see [CHANGELOG.md](CHANGELOG.md)). A release that changes what is stored in your tables says so at the top of its changelog entry, and `upgrade()` rebuilds them in place ([docs/migrations.md](docs/migrations.md#after-an-upgrade-of-this-package)).

```sh
npm install fts5-stem@alpha
```

It ships as ES modules and CommonJS, with TypeScript types. For Deno and Bun, it's also on [JSR](https://jsr.io/@mmcintosh/fts5-stem) as `@mmcintosh/fts5-stem`, as TypeScript source:

```sh
deno add jsr:@mmcintosh/fts5-stem@^0.1.0-alpha.9
bunx jsr add @mmcintosh/fts5-stem@^0.1.0-alpha.9
```

Deno doesn't install a version less than a day old by default: for the first day after a release, set `"minimumDependencyAge": 0` in `deno.json`.

Imports from JSR name `@mmcintosh/fts5-stem` where the examples here have `fts5-stem`, and the same entry points: `@mmcintosh/fts5-stem/es`.

The API reference, every export with its types and documentation, is on [JSR](https://jsr.io/@mmcintosh/fts5-stem/doc), built from the source.

To see it work, there's a [playground](examples/playground): a page that searches 140 illustrated postcards in all 61 languages, in your browser, and shows why each one matched.

## Features

- 61 languages: 46 stemmed, Chinese, Japanese and Thai [split into words](#chinese-japanese-and-thai), and 12 [searched as written](#languages), with no stemmer yet. 35 stemmers are from official Snowball 3.2.1, verified against upstream's own vocabularies: 11.5 million words, 0 mismatches, Arabic's 9.2 million included. Eight are [ported from Lucene, Wikimedia and Orama](#languages) and checked against upstream's own code, upstream's unit tests included where there are any. Croatian, Bosnian and Malay use the stemmer of a related language.
- Language-tagged stems. Spanish "noche" and German "noch" both stem to `noch`, so each stem carries its language (`esnoch`, `denoch`) and never matches across languages.
- The same pipeline on both sides: normalize, elide (French, Italian, Catalan), stem.
- Exact and stemmed matching together. The original words stay searchable next to the stems, in one FTS5 table, ranked by one `bm25()`, and an exact match outranks a stem-only one.
- Searches typed without accents find accented words through their stems too. A word with accents is also indexed with the stem of the word without them, where that differs: `había` is indexed as `eshab` and also as `eshabi`, the stem of `habia`, so a search for `habia` or `habian` finds it. On MIRACL Spanish questions typed without accents, that raised nDCG@10 from 0.457 to 0.469 (p < 0.001), the score of the questions with accents. It made no difference to questions typed with accents, and made the index 1.5% larger.
- Highlighting and snippets that mark what the search matched: `noche` marks "Noches", `habia` marks "había", and a phrase is marked only where its words come in order. A fuzz test checks the marks against FTS5: for a word, a phrase or a prefix, a row has a mark exactly when the query matched it.
- Rows and queries with no language. `pickLanguages()` turns a language detector's scores into the languages to index or search in: the best one when it's clearly ahead, or else all of yours. You bring the detector.
- Typo correction, from a list of your table's own words. `defineWordList()` needs no SQLite extension, so it works on D1.
- Synonyms, from your own lists, added at search time: changing a list needs no reindexing. Matched through stems, so a rule for `coche` works for `coches` too.
- Safe for any search-box input. Words are always quoted and never parsed as FTS5 syntax, and a fuzz test checks that no input produces an FTS5 error.
- Stale-index detection and rebuild. The table's fingerprint (analyzer version, tag option, tokenizer, columns) is stored next to it. `status()` tells you whether the index is current, needs its stems rebuilt, or needs a new table, and `rebuildStems()` rebuilds the stems in place, in batches, from the text and each row's recorded languages. `upgrade()` does both, after an upgrade of this package. A rebuild that is cut short goes on from where it stopped, and `maxRows` spreads one over several requests, for [large tables](docs/migrations.md#large-tables). Each language has its own `outputVersion`, so an upgrade rewrites only the rows in languages whose stems changed. The tests run it in D1 and Durable Object SQLite.
- Migrations. `migrationSql()` gives the table as a migration, with guides for Wrangler (D1), Drizzle and Kysely in [docs/migrations.md](docs/migrations.md), each tested. Ready-made runners for D1, Durable Objects, `node:sqlite`, `better-sqlite3`, `bun:sqlite`, node-postgres, PGlite and mysql2 run the rebuild.
- Hybrid search. `fuseRankings()` merges FTS5's results with a vector index's (Cloudflare Vectorize, pgvector, any other) by reciprocal rank fusion, measured on MIRACL in three languages with `bge-m3` ([Hybrid search](#hybrid-search)).
- PostgreSQL, MySQL and MariaDB too: `fts5-stem/postgres` and `fts5-stem/mysql` write the same words and stems, and the same queries, in each database's own form, and find the same rows as FTS5 ([PostgreSQL](#postgresql), [MySQL and MariaDB](#mysql-and-mariadb)).
- Stop word lists for 20 languages, from Snowball and from Jacques Savoy (Arabic, Persian, Hindi). They are opt-in, for faster "any word" queries.
- Script-aware normalization. Arabic letters typed on Persian or Urdu keyboards, and the Hindi and Nepali nukta, are normalized before stemming, since Snowball's own stemmers don't unify them.
- Test vectors for ports. [vectors/vectors.json](vectors) holds inputs and this package's outputs for every step, from stemming to MATCH expressions and highlights, so a port to PHP, Python, Go or Rust can prove it matches exactly. CI keeps it current.
- Only the languages you use, with one entry point per language. Measured by bundling the built package with esbuild, minified and gzipped, the analyzer is 1.3 KB, or 9.8 KB with the table helpers, 10.3 KB with synonyms too and 12.6 KB with typo correction (10.6 KB with the PostgreSQL table instead, 11.2 KB with the MySQL one), and a typical language adds 1.6 to 3 KB. Chinese, Japanese and Thai add 0.7 KB together, and the eight ported stemmers 0.3 to 8.1 KB each. The analyzer with Spanish, French, German, Portuguese, Italian, Dutch, Polish and Russian is 12 KB. Serbian, the largest, adds 12.2 KB, and the analyzer with all 58 language entry points is 80 KB.

## How it works

Each FTS5 table gets a stem column next to each text column. `defineSearchTable` describes the table and gives you the SQL. It runs SQL only through a runner you pass it, to rebuild stems or [correct typos](#typos), so it works with D1, Durable Object storage, `node:sqlite`, Bun and any other SQLite client. For migrations and upgrades, see [docs/migrations.md](docs/migrations.md).

```ts
import { d1Runner, defineSearchTable } from 'fts5-stem';
import { german } from 'fts5-stem/de';
import { spanish } from 'fts5-stem/es';

const docs = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });

// Once, or in a migration: the table, and a small table that records its fingerprint.
for (const sql of docs.migrationSql()) await env.DB.exec(sql);

// Each row, stemmed in the row's language. A row inserted again replaces the one there.
await env.DB.prepare(docs.insertSql()).bind(...docs.insertParams(id, spanish, [title, body])).run();
// And a row deleted:
await env.DB.prepare(docs.deleteSql()).bind(id).run();

// After an upgrade of this package: rebuilds the stems in place if the analyzer changed.
const { status } = await docs.upgrade(d1Runner(env.DB), { languages: [spanish, german] }); // every language the rows use
// 'table' means the tokenizer or columns changed: drop the table (dropSql), migrate (migrationSql), refill it.

// Searching, in the searcher's language.
const match = docs.match(userInput, spanish); // null when there is nothing to search for
if (match) {
  const { results } = await env.DB
    .prepare(`SELECT rowid, title FROM docs_fts WHERE ${docs.matchSql()} ORDER BY ${docs.orderBySql({ weights: { title: 5 } })} LIMIT 20`)
    .bind(match)
    .all();
  // Highlighting what matched: one highlighter per query, for every row and column.
  const marks = docs.highlighter(userInput, spanish);
  const snippets = results.map((r) => marks.snippet(r.body)); // [{ text, hit }, …], up to 200 characters
}
```

That creates:

```sql
CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
  title, body,            -- the original text
  title_stem, body_stem,  -- language-tagged stems
  lang UNINDEXED,         -- each row's language codes, for rebuilding the stems
  tokenize = "unicode61 remove_diacritics 2 categories 'L* N* Co M*'"
);
```

and, for the search "noches de verano" in Spanish, a MATCH that requires every word, each as itself or as its stem:

```
({title body} : "noches" OR {title_stem body_stem} : ("esnoch")) AND ({title body} : "de" OR …) AND …
```

## Choices to know about

### The tokenizer

The `categories` option keeps combining marks inside words. Without it, FTS5 splits Hindi, Nepali, Bengali, Telugu, Tamil and Thai words at every vowel sign, so a stem such as `hiकिताब` would be indexed as three tokens. D1 and Durable Object SQLite accept the option, in local workerd and in production D1.

### All words or any word

`match()` requires every word by default; `{ mode: 'any' }` needs only one.

On D1, with a million Wikipedia passages, "any word" for a whole question took a median 1.8 s of D1's time and read 1.9 million rows, and D1 refused some queries as overloaded. With stop words left out it took 74 ms and read 100,000 rows ([bench/d1-speed](bench/d1-speed)). "All words" took 7 ms with stop words left out, but found something for only 370 of the 648 questions.

Trying all words first, then any word when that finds less than a page, was no better. On MIRACL it scored up to 0.027 nDCG@10 lower than any word alone, and on D1 it saved little time, because all words rarely filled a page.

For questions, or any long query, on a large table, use any word with stop words left out. That scored as well as with every word in Spanish and French. In Hindi (0.414 against 0.394) and Arabic, [keep the stop words](#stop-words).

### What people type

`match()` reads search box syntax, as PostgreSQL's `websearch_to_tsquery` does; `{ syntax: 'words' }` turns it off. Whatever is typed, words are quoted, so no input causes an FTS5 error or matches every row. Three forms are recognized:

- `"noches de verano"` is a phrase. Its words must appear in that order, ignoring case and accents, without stems. A single quoted word also turns stems off. Typographic quotes (as phones type them), fullwidth quotes and guillemets work too.
- `-verano` and `-"de día"` are exclusions. A row is left out if the word would have matched it, through its stems too. A query of exclusions alone gives null. The Unicode and fullwidth minus signs (−, －) work too.
- `invierno OR playa` means either word. `OR` must be in capitals, and it binds closer than the words around it, so `noche invierno OR playa` needs noche and one of the other two.

### Search as you type

With `{ prefix: true }`, the last word counts as a prefix while it's being typed: `noc` finds noche and nocturno. Once a space or punctuation follows it, it's a whole word again. The word being typed is also stemmed as if it were whole, so a finished word still finds its other forms.

A prefix needs at least 3 characters (`minPrefixLength`), counted after any apostrophe, where FTS5 splits the word (`l'av` is 2). A shorter last word is searched as a whole word.

Short prefixes are slow and, on D1, costly. On a million Wikipedia passages, ranking the matches for a 3-letter prefix took 50 to 220 ms, for 2 letters 1 to 1.6 s, and for 1 letter up to 5 s. FTS5's own `prefix` index option didn't help: it made the table 38% larger and ranked queries barely faster. On D1, with a million passages, searches sent at every keystroke took a median 31 ms of D1's time, and 99% under 630 ms.

### Typos

`defineWordList()` keeps a list of the table's own words, and corrects a query's words that find nothing, or next to nothing: `cancoin` becomes `canción`, spelled as your rows spell it.

```ts
import { d1Runner, defineWordList } from 'fts5-stem';

const words = defineWordList(docs);
const runner = d1Runner(env.DB);

// Once, or in a migration, after the search table.
for (const sql of words.createSql()) await env.DB.exec(sql);

// After loading the rows, and then from time to time: the list doesn't follow the table by itself.
await words.refresh(runner);

// Searching: correct, then search as usual, with the same languages and options.
const { query, corrections } = await words.correct(runner, userInput, spanish);
const match = docs.match(query, spanish);
if (corrections.length) showMessage(`Showing results for ${query}`); // with a link to search for userInput as typed
```

With one typo put into each of 2,396 MIRACL questions in eight languages ([bench/typos](bench/typos)), in nDCG@10:

| | Spelled right | With a typo | Corrected |
|---|---|---|---|
| Questions | 0.407 | 0.258 | 0.357 |
| Two-word searches | 0.195 | 0.039 | 0.164 |
| Two-word searches, both words required | 0.184 | 0.009 | 0.150 |

With both words required, 86% of the misspelled searches found nothing, and 13% once corrected (5% when spelled right). Correct queries kept their scores: 1.2% of the questions were changed, with no measurable difference. Arabic and Persian gain least, because their words are short and a typo often makes another real word.

Always offer the search as typed as well. A small table lacks many correct words, and the closest word it has may be another one: with 10,000 passages, 2 to 9% of correctly spelled words from the questions got a suggestion, depending on the language, and with 100,000, 0.4 to 4.4%.

For 100,000 passages the list adds 14 to 49 MB, about 9% of the table's size in English and 33% in Finnish, and took 3 to 9 seconds to fill. Correcting a query took a median 4 to 29 ms in `node:sqlite`, and a query with nothing to correct needs one quick lookup.

On D1, with a million passages ([bench/d1-speed](bench/d1-speed)), correcting a question with a typo took a median 20 ms of D1's time, 99% under 62 ms, and read about 220 rows. A question spelled right took 2.6 ms and read 36. `refresh()` works in short steps and rests after each, so searches carry on: at that size it took 18 to 44 seconds, and none of the 690 searches sent meanwhile failed. It writes only what changed, and if it's interrupted, the list stays usable: run it again. The Workers Free plan allows 50 queries per request, enough to refresh the list of about 100,000 such passages in English or Spanish, or 40,000 in Finnish.

On larger tables, `{ minRows: 3 }` keeps the list to words found in at least three rows, which made it about three times smaller and faster with no loss of accuracy.

A word is corrected if no row has it, exactly or through its stems, or if fewer than 10 do and the closest word is in at least 100 times as many. It must have 4 letters or more, and the suggestion must be one edit away, or up to two from 8 letters: a letter added, left out or changed, or two neighbours swapped. At most 3 words are corrected per query (`maxCorrections`). With `prefix: true`, the word being typed is left alone, so once the user submits the search, correct it without `prefix`. Words in a phrase, excluded words, and stop words you leave out are never corrected. Words in Chinese, Japanese and Thai aren't corrected.

Word lists need SQLite 3.38 or later, for FTS5's trigram tokenizer and the JSON functions. D1 and Durable Objects have both.

### Synonyms

`defineSynonyms()` reads a synonym list for one language, in the format Solr and Elasticsearch read, and `match()` searches for each word in it as itself or any of its synonyms:

```ts
import { defineSynonyms } from 'fts5-stem';

const synonyms = defineSynonyms(spanish, [
  'coche, auto, automóvil', // each finds the others
  'portátil => laptop', // portátil finds laptop, not the other way round
  'nyc, nueva york', // an entry of several words is searched as a phrase
]);

const match = docs.match(userInput, spanish, { synonyms });
const marks = docs.highlighter(userInput, spanish, { synonyms });
const { query } = await words.correct(runner, userInput, spanish, { synonyms }); // leaves the list's words alone
```

- **Words are compared through their stems**, ignoring case and accents: `coches` finds auto and automóvil, and each synonym is searched through its own stems too.
- **A list never makes a search find less.** The words typed are kept and their synonyms added. `nueva york` finds what it found without the list, or nyc; `nyc` also finds "Nueva York", as a phrase. With several entries possible, words typed in a row are matched with the longest entry first.
- **Not added:** synonyms inside a quoted phrase, for the word being typed, or synonyms of synonyms. `-coche` leaves out auto and automóvil too. Entries are matched before stop words are left out, so `pan de queso` keeps its `de`.
- **Each synonym costs time.** It adds the rows it matches to those the search ranks. On a million Wikipedia passages in `node:sqlite`, a two-word search took a median 4 ms, 15 ms with one synonym per word, 52 ms with five and 122 ms with ten. Those synonyms were drawn at random from the table's words; real ones share more rows with the words they stand for. A word may have at most 10 by default (`maxSynonyms`).
- **A synonym match ranks like the word typed.** FTS5 can't weight one word of a search below another, so a row found through a synonym can rank as high as one with the word typed, and higher if the synonym is rarer.
- **In Chinese, Japanese and Thai**, a rule applies when what's typed between spaces or punctuation is one of its entries, as written.

Keep lists short and written for your own content. Adding synonyms from large thesauri made little difference in one study ([Voorhees](https://trec.nist.gov/pubs/trec2/papers/txt/21.txt), with WordNet) and made search worse on average in another, though it helped some queries ([Hersh et al., 2000](https://pmc.ncbi.nlm.nih.gov/articles/PMC2244120), with a medical thesaurus). There's no public benchmark for a site's own synonyms, so this package makes no claim about how much they help.

### Several languages

Pass a list for a query whose language you don't know (`docs.match(q, [spanish, german])`), or for a row with text in several languages.

### Chinese, Japanese and Thai

These are written without spaces, so FTS5 takes a whole sentence for one word and finds almost nothing in it. The package splits the text into words with `Intl.Segmenter`, which Node, Bun, Deno, Cloudflare Workers and browsers have built in, and indexes those. Use the languages like any others:

```ts
import { chinese } from 'fts5-stem/zh';

docs.insertParams(id, chinese, [title, '我在北京大学学习']);
docs.match('北京大学', chinese); // the rows with 北京 and 大学
docs.match('"北京大学"', chinese); // the rows with the two next to each other
```

On MIRACL's questions, searched for any word at the default weights, in nDCG@10 ([bench/miracl](bench/miracl)):

| Language | Passages | Questions | Without the language | With it |
|---|---|---|---|---|
| Chinese | 1.00M, sampled from 4.9M | 393 | 0.002 | **0.290** |
| Japanese | 1.03M, sampled from 7.0M | 860 | 0.080 | **0.453** |
| Thai | 0.54M, all | 733 | 0.183 | **0.474** |

Each gain is significant (p < 0.001). The weighting chosen on MIRACL's train questions did no better than the default: in Japanese it is the default, and in Chinese and Thai it scored 0.007 and 0.003 higher, not significantly. Two-word searches that require both words found nothing in 86% of Chinese cases, 60% of Japanese and 64% of Thai without the language, and in 18%, 6% and 2% with it. Those searches were cut from the questions with the same splitter, which flatters the package. A whole question searched for any word is slow on tables this size, a median of 1.0 s in Japanese in `node:sqlite`; requiring all words of a short search took 3 to 5 ms.

- **The query needs the language too.** A search without `chinese` among its languages finds only whole stretches of Chinese text.
- **Split words count as words.** "All words" requires each of them, "any word" needs one, `maxWords` counts them, and stop words are left out of them. The package has no stop word lists for these languages, but you can pass your own.
- **A part of a longer word isn't found.** 搜尋引擎 (search engine) is one word, so a search for 搜尋 alone misses it, unless you search with `prefix: true`.
- **Simplified and traditional Chinese are different words.** A search in one doesn't find text in the other.
- **The same runtime should index and search**, or at least runtimes with similar versions. On 20,000 Wikipedia passages in each language, Node and Cloudflare Workers split every Thai one alike, and all but 7 Chinese and 2 Japanese ones. An update of the runtime's dictionaries may change a few words in the same way; `rebuildStems()` with `restart: true` brings the index in line.
- **Typos aren't corrected** in text without spaces.

### When the language isn't known

If you know the searcher's language, for example from the page they are on, use it: nothing measured did better. When you don't, a language detector can help, and `pickLanguages()` reads its scores. The package doesn't include a detector, so use any that scores languages, higher for more likely. With [ELD](https://www.npmjs.com/package/eld):

```ts
import { eld } from 'eld/medium';
import { pickLanguages } from 'fts5-stem';

const languages = [english, spanish, german]; // the languages your rows are in

// A query: the detected language, or all of them when the detector isn't sure.
const chosen = pickLanguages(eld.detect(q).getScores(), { languages });
const match = docs.match(q, chosen);

// A row with no language: the detected one, or your main language.
const rowLanguages = pickLanguages(eld.detect(body).getScores(), { languages, fallback: english });
const params = docs.insertParams(id, rowLanguages, [title, body]);
```

The best language is used alone when its score is at least 0.1 ahead of the second (`margin`). That default was measured with ELD, so check it with another detector.

On a table of a million Wikipedia passages in five languages ([bench/detect](bench/detect)), in nDCG@10:

| Languages searched | Questions | Two-word searches |
|---|---|---|
| The query's own, known | 0.513 | 0.299 |
| `pickLanguages()` with ELD | 0.513 | 0.273 |
| All five | 0.491 | 0.269 |

For whole questions, detecting is within 0.001 of knowing. For one or two words, there is little for a detector to go on, and it was no better than searching all five (p 0.14), so on a site with short searches you can leave the detector out and pass every language. For rows, it chose one language for 98.2% of passages, and was right for 99.7% of those.

ELD's medium database adds about 570 KB gzipped to a Worker. It doesn't know Afrikaans, Esperanto, Galician (it reports Portuguese), Irish, Kazakh, Luxembourgish, Macedonian, Maltese, Nepali, Sesotho, Swahili, Welsh or Yiddish, nor Bosnian apart from Croatian, and reports Indonesian as Malay (`ms`), which the package reads as Indonesian, since it stems both alike.

### Stop words

`match()` can leave very common words out, which makes "any word" queries on large tables much faster. Lists for 20 languages are in `fts5-stem/stopwords`, one export each, so a bundle holds only the lists it imports: `docs.match(q, spanish, { stopWords: spanishStopWords })`. The eight languages with ported stemmers, and the twelve with no stemmer yet, have none; you can pass your own.

They are opt-in, and for speed, not quality. Measured on MIRACL in nine languages, leaving them out lowered Hindi by 0.019 nDCG@10 and Arabic by 0.014 (both p < 0.001), raised Finnish by 0.006 (p 0.011), and made no significant difference in Spanish, French, German, English, Persian or Indonesian. Keep stop words in for Hindi and Arabic.

Words are compared after case and accent folding, so "MAS" and "más" both match. A query made only of stop words keeps them all. Only plain words are left out, never words in a phrase, joined by `OR`, excluded, or being typed.

### Highlighting

`highlighter()` takes the same arguments as `match()` and marks what it matched: words matched exactly or through their stems (whole), phrases where their words come in order, and the prefix being typed. Excluded words and stop words left out of the query aren't marked.

`pieces(text)` gives the whole text in pieces, `{ text, hit }`. `snippet(text, languages, { maxLength })` gives the part with the most different query words, cut at word boundaries, with `…` where it was cut. `ranges(text)` gives the offsets. The pieces are plain text, not HTML, so put them in the page as text (or escape them) and wrap the hits in `<mark>`.

Stems are matched in the row's languages. Pass them when they differ from the query's (`marks.snippet(r.body, rowLanguages)`); `undefined` means the query's. The marks follow the documented tokenizer; with another one, exact matches may be marked differently.

### Weights

`rank()` lists a weight for every column; `orderBySql()` is the same with its direction (`ASC` for FTS5's `bm25`, where lower is better, and `DESC` for PostgreSQL and MySQL), so a query moved between engines can't come out reversed. A weight for a name that isn't a column throws. Stem columns weigh 4 times their text columns by default (`stemWeight`). On MIRACL, that beat equal weights in all eleven languages with stems measured, by 0.012 to 0.045 nDCG@10 (p < 0.001 in nine, p 0.003 in German, p 0.022 in Persian).

No single weight is best everywhere. A `stemWeight` of 8 scored higher in Indonesian (+0.009), Arabic (+0.007) and Finnish (+0.006), each p < 0.001, and Telugu (+0.007, p 0.021), and lower in Hindi (-0.009, p 0.026) and Persian (-0.008, p 0.006); in the other five it made no significant difference.

## Measured on MIRACL

[MIRACL](https://github.com/project-miracl/miracl) is a retrieval benchmark of real questions with human relevance judgments over Wikipedia.

Nine languages were measured in December 2026 with this package's analyzer and tokenizer in `node:sqlite`, with the harness in [bench/miracl](bench/miracl). nDCG@10 on MIRACL's dev questions:

| Language | Passages | Dev questions | Exact words only | FTS5 `porter` | This package, default weights |
|---|---|---|---|---|---|
| Arabic | 2.06M, all | 2,896 | 0.376 | 0.376 (no change) | **0.423** (+12.3%) |
| English | 1.06M, sampled from 32.9M | 799 | 0.489 | 0.500 (+2.2%, not significant) | **0.516** (+5.5%) |
| Finnish | 1.88M, all | 1,271 | 0.440 | 0.440 (no change) | **0.481** (+9.2%) |
| French | 0.99M, sampled from 14.6M | 343 | 0.263 | 0.272 (+3.5%, not significant) | **0.292** (+11.2%) |
| German | 1.06M, sampled from 15.9M | 305 | 0.310 | 0.321 (+3.5%, not significant) | **0.349** (+12.7%) |
| Hindi | 0.51M, all | 350 | 0.364 | 0.366 (+0.5%, not significant) | **0.418** (+14.7%) |
| Indonesian | 1.45M, all | 960 | 0.321 | 0.320 (no change) | **0.346** (+8.0%) |
| Persian | 2.21M, all | 632 | 0.277 | 0.282 (+1.6%, not significant) | 0.281 (+1.3%, not significant) |
| Spanish | 1.06M, sampled from 10.4M | 648 | 0.423 | 0.457 (+8.0%) | **0.469** (+10.8%) |

In every language but Persian, this package's gain over exact words only is significant (p < 0.001), and so is its gain over `porter` (p < 0.001 in Arabic, English, Finnish, Hindi and Indonesian; German p 0.001, French p 0.022, Spanish p 0.045), in a paired randomization test.

**Persian gains nothing measurable.** Stems neither help nor hurt there (p 0.57). Snowball's Persian stemmer leaves many words of these questions as they are, and cuts some that it shouldn't: the name برهان becomes بره.

Bengali and Telugu, with the ported stemmers, are under [Languages](#languages), and Chinese, Japanese and Thai under [Chinese, Japanese and Thai](#chinese-japanese-and-thai).

### How to read it

Exact words only and `porter` are each at their best scale, with the title weighted 5 times the body throughout. The scale was chosen on MIRACL's train questions, and the scores are on its dev questions, which the choice never saw. MIRACL has no German train questions, so for German it was chosen on the dev questions, which favours the two baselines. The last column is `rank()`'s default, the same for every language: stems at 4 times the weight of exact words.

Recall@100 rises too, except in Persian (0.695 to 0.703): for example, Arabic from 0.753 to 0.836, German from 0.673 to 0.761, French from 0.710 to 0.812.

With accent-free stems, Spanish questions typed without accents score 0.469 instead of 0.457 (p < 0.001). The Spanish, French and Hindi rows were measured just before those stems were added; for Spanish and French questions typed with accents they change the score by 0.001 to 0.002, not significantly.

Two caveats apply. The corpora for Spanish, French, German and English are samples: every judged passage plus 1 in 10 of the others for Spanish, 1 in 15 for French and German, 1 in 32 for English. That raises absolute scores and probably flatters changes that add matches, so compare columns within a language, not languages with each other. And the baseline is simple: the query is an OR of the question's words, so the percentages are gains over that, not over a tuned search engine.

To reproduce, see [bench/miracl](bench/miracl); `node bench/miracl/compare.mjs` recomputes every comparison quoted here from the results files.

## Languages

Albanian, Arabic, Armenian, Basque, Bengali, Bosnian, Bulgarian, Catalan, Chinese, Croatian, Czech, Danish, Dutch, English, Esperanto, Estonian, Finnish, French, Galician, German, Greek, Hindi, Hungarian, Indonesian, Irish, Italian, Japanese, Latvian, Lithuanian, Malay, Nepali, Norwegian, Persian, Polish, Portuguese, Romanian, Russian, Serbian, Sesotho, Slovak, Slovenian, Spanish, Swedish, Tamil, Telugu, Thai, Turkish, Ukrainian and Yiddish, and, with no stemmer yet, Afrikaans, Azerbaijani, Belarusian, Georgian, Icelandic, Kazakh, Luxembourgish, Macedonian, Maltese, Swahili, Tagalog and Welsh.

Croatian and Bosnian use Snowball's Serbian stemmer, which is based on a Croatian one, and Malay uses the Indonesian stemmer. Wikipedia's search likewise stems Bosnian and Croatian with a Serbian stemmer and Malay with an Indonesian one. Import `serbian` or `indonesian` for them: `findLanguage()` and `pickLanguages()` read the tags `hr`, `bs` and `ms` as those languages, and their stems share Serbian's and Indonesian's tags, as Norwegian's do for `nb` and `nn`. In running Croatian text, the Serbian stemmer joins a word's forms about as well as it does in Serbian (F1 89.8 against 91.1), and on a list of Malay and Indonesian forms the Indonesian stemmer scores 88.5, against 79.4 for no stemming, and 87.4 against 82.5 on its smaller Malay-only part ([bench/stemmers](bench/stemmers)).

The twelve languages with no stemmer yet are searched as written: a search finds the forms it was typed in, and not other forms of the word. The rest works as in other languages: case and accent folding, the search box syntax, search as you type, highlighting, typo correction and synonyms. They have no stop words. When one of them gets a stemmer, its `outputVersion` is raised and `status()` reports that the stems need rebuilding.

Vietnamese isn't among them. FTS5 removes accents, and in Vietnamese the accents mark the tones: `ma`, `má`, `mà`, `mã`, `mạ` and `mả` are six different words that FTS5 would read as one.

Snowball has no stemmer for eight of the languages above, so theirs are ported to JavaScript from other projects, under the Apache License 2.0 (Slovak's suffix list is also under the MIT License). Each port is checked against upstream's own code, run by [tools/vendor-ported.mjs](tools/vendor-ported.mjs), and the Lucene and Wikimedia ports pass upstream's unit tests for them. Sources, tests and scores are in [bench/stemmers](bench/stemmers):

| Language | Ported from | Joins a word's forms in running text (F1; first five letters in brackets) | On MIRACL (nDCG@10, exact words only → default) |
|---|---|---|---|
| Albanian | Lucene main (in no release yet) | 88.4 (86.7) | |
| Bengali | Lucene 10.6.1 | | 0.418 → **0.469** |
| Bulgarian | Lucene 10.6.1 | 86.9 (79.8) | |
| Galician | Lucene 10.6.1 | 84.7 (79.1) | |
| Latvian | Lucene 10.6.1 | 86.2 (75.6) | |
| Slovak | Wikimedia's search, commit 0202434 | 83.2 (78.7) | |
| Slovenian | Orama (in no release yet) | 90.5 (74.5) | |
| Telugu | Lucene 10.6.1 | | 0.428 → **0.455** |

For comparison, Snowball's Spanish and Ukrainian stemmers score 88.6 and 88.1 on running text. Like most light stemmers, these join the forms of nouns and adjectives well and far fewer forms of verbs. Sorani Kurdish, which Lucene also stems, was left out: on its dictionary it scored below keeping the first five letters.

## PostgreSQL

`fts5-stem/postgres` gives the same search on PostgreSQL 14 and later: the same words, stems and query syntax, with stop words, synonyms and highlighting. The package writes the `tsvector` and the `tsquery` itself, so PostgreSQL's text search parser, its configurations and the database's locale play no part, and every language is split into words and folded as in FTS5.

```ts
import { definePostgresTable, postgresRunner } from 'fts5-stem/postgres';
import { spanish } from 'fts5-stem/es';

const docs = definePostgresTable({ name: 'docs_search', columns: ['title', 'body'] });

// Once, or in a migration: the table, its GIN index, and the fingerprint.
for (const sql of docs.migrationSql()) await client.query(sql);

// Each row, stemmed in the row's language. A row inserted again replaces the one there.
await client.query(docs.insertSql(), docs.insertParams(id, spanish, [title, body]));

// After an upgrade of this package: rebuilds the tsvectors in place if what it writes changed.
await docs.upgrade(postgresRunner(client), { languages: [spanish] });

// Searching, in the searcher's language: null when there is nothing to search for.
const query = docs.match(userInput, spanish);
if (query) {
  const { rows } = await client.query(
    `SELECT id, title FROM docs_search WHERE ${docs.matchSql()} ORDER BY ${docs.orderBySql({ weights: { title: 5 } })} LIMIT 20`,
    [query],
  );
}
```

`client` is node-postgres (`pg`) or PGlite; with another client, pass `match()`'s text as the query's parameter. The table has an `id` (`bigint` unless `idType` says otherwise), the text columns, each row's language codes, and a `search` column with the words of every column, as FTS5 folds them, and their tagged stems.

- **The same rows as FTS5.** A fuzz test runs 1,500 random queries in twelve languages, with phrases, prefixes, OR, exclusions, stop words and synonyms, on the same 300 rows in an FTS5 table and in PostgreSQL, and requires the same rows from both every time.
- **Ranking is weaker than FTS5's.** `rank()` uses PostgreSQL's `ts_rank`, which doesn't weigh a word by how rare it is. On 648 Spanish MIRACL questions over 249,591 passages, it scores nDCG@10 0.453 where FTS5's `bm25` scores 0.576; in German, 0.335 against 0.420, and in French, 0.319 against 0.376. Its defaults (stems weighing 4 times the words, no length normalization) scored best of the 13 settings tried; the rest are in [bench/postgres](bench/postgres).
- **Speed**: on the same passages, the 10 best rows for a question took a median 1.0 ms in PostgreSQL and 1.9 ms in FTS5 when every word must match. When any word may match, they took 107 ms and 20 ms: a question in that mode matches many rows, and PostgreSQL reads each one's `tsvector` from the table to rank it, where FTS5 ranks from its index.
- **Weights**: PostgreSQL has four weight labels. The first column's words and stems are weighed on their own, and the other columns together, so `rank()` takes one weight for every column after the first.
- **PostgreSQL's limits**, which FTS5 doesn't have: a phrase isn't found past the 16,383rd word of a row, a word that comes more than 256 times in a row keeps only its first 256 places for phrases, a word longer than 2,047 bytes is left out, and so are the words that would take a row's `tsvector` past 1 MB. NUL characters, which PostgreSQL's text can't hold, are removed.
- **Not yet**: typo correction (`defineWordList()`) works with FTS5 only.

## MySQL and MariaDB

`fts5-stem/mysql` gives the same search on MySQL 8.4 and later and MariaDB 10.11 and later, with InnoDB's FULLTEXT index: the same words, stems and query syntax, with stop words, synonyms and highlighting. The package writes the indexed text and the boolean mode query itself, so InnoDB's parser, its stop words and the column's collation play no part, and every language is split into words and folded as in FTS5.

```ts
import { defineMysqlTable, mysqlRunner } from 'fts5-stem/mysql';
import { spanish } from 'fts5-stem/es';

// The title is written 3 times into the index, so it counts 3 times in ranking.
const docs = defineMysqlTable({ name: 'docs_search', columns: ['title', 'body'], weights: { title: 3 } });

// Once, or in a migration: the table, its FULLTEXT index, and the fingerprint.
for (const sql of docs.migrationSql()) await connection.query(sql);

// Each row, stemmed in the row's language. A row inserted again replaces the one there.
await connection.query(docs.insertSql(), docs.insertParams(id, spanish, [title, body]));

// After an upgrade of this package: rebuilds the indexed text in place if what it writes changed.
await docs.upgrade(mysqlRunner(connection), { languages: [spanish] });

// Searching, in the searcher's language: null when there is nothing to search for.
const query = docs.match(userInput, spanish);
if (query) {
  const [rows] = await connection.query(
    `SELECT id, title FROM docs_search WHERE ${docs.matchSql()} ORDER BY ${docs.orderBySql()} LIMIT 20`,
    [query, query],
  );
}
```

`connection` is a mysql2 connection or pool (`mysql2/promise`); with another client, pass `match()`'s text as both parameters. The table has an `id` (`BIGINT` unless `idType` says otherwise, such as `VARCHAR(64)`), the text columns, each row's language codes, and a `search` column with the words of every column, as FTS5 folds them, and their tagged stems.

- **The same rows as FTS5.** The same fuzz test as PostgreSQL's, on MySQL 8.4 and MariaDB 10.11 and 11.8 in CI, requires the same rows from both every time. The one difference: boolean mode has no prefix inside a phrase, so a word being typed that FTS5 splits, such as `l'avio`, finds `l` and `avio…` anywhere in the row, not only side by side.
- **How words are written.** InnoDB's tables of letters are old: it would split words on thousands of letters, marks and digits it doesn't know (about 2,900 in Unicode 16), on the private use area, and on every character past U+FFFF. The package keeps only the characters InnoDB keeps, from a list measured on the servers, and writes each other one as `_` and four characters, so InnoDB keeps every word whole, whatever Unicode version the JavaScript runtime has. Each word also gets a two-character label, so no word is too short for InnoDB to index or on its list of stop words.
- **Ranking is weaker than FTS5's.** `rank()` is InnoDB's relevance, which has no column weights: `weights` writes a column more than once instead. On the same 648 Spanish questions as PostgreSQL, it scores nDCG@10 0.437 with the title written 3 times and 0.392 without, where FTS5's `bm25` scores 0.576 and PostgreSQL 0.453. Details are in [bench/mysql](bench/mysql).
- **Speed**: the 10 best rows for a question took a median 23 ms in MySQL and 1.8 ms in FTS5 when every word must match, and 115 ms and 18 ms when any word may match (MySQL 8.4 in Docker, with a 1 GB buffer pool).
- **MySQL's limits**, which FTS5 doesn't have: a word longer than 84 characters as written isn't indexed: 82 letters, or 16 written-out characters such as Georgian capitals, which take 5 each, the server's `innodb_ft_min_token_size` must stay at 3 or less (the default), and rows are found once their transaction commits.
- **Not yet**: typo correction (`defineWordList()`) works with FTS5 only.

## Hybrid search

`fuseRankings()` merges ranked lists of ids into one ranking, by reciprocal rank fusion: each id scores 1 / (k + rank) in each list it's in, and the scores add up. Only ranks count, so an FTS5 search and a vector index merge without putting their scores on one scale. On Cloudflare, with D1, Workers AI and Vectorize:

```ts
import { fuseRankings } from 'fts5-stem';

const match = docs.match(userInput, spanish);
const keyword = match
  ? (await env.DB.prepare(`SELECT rowid FROM docs_fts WHERE ${docs.matchSql()} ORDER BY ${docs.orderBySql()} LIMIT 100`).bind(match).all())
      .results.map((r) => String(r.rowid))
  : [];
const { data } = (await env.AI.run('@cf/baai/bge-m3', { text: [userInput] })) as { data: number[][] };
const vector = (await env.VECTORS.query(data[0], { topK: 100 })).matches.map((m) => m.id);

const results = fuseRankings([keyword, vector], { weights: [0.25, 1], k: 10, limit: 20 });
// [{ id, score, ranks: [keyword rank, vector rank] }, …]
```

- **Give each passage the same id in both.** Here the vector's id is the FTS5 rowid as a string: Vectorize's ids are strings, and `fuseRankings()` throws if the lists mix strings and numbers, which would never match.
- **Take up to 100 from each.** Vectorize returns at most 100 matches, or 50 with their values or metadata.
- **Give the keyword list a low weight**, as above: `weights: [0.25, 1]` with `k: 10`, keyword list first. `weights` takes one weight per list, and a smaller `k` favours first places. Measured below, it was the one setting never significantly worse than vector search alone.
- **The defaults are k 60 and equal weights**, as in Elasticsearch and OpenSearch, but with a strong embedding model they did worse than vector search alone in four of six tests.

Measured on MIRACL in Spanish, German and French, with `bge-m3` through Workers AI, about 250,000 passages per language, the dev questions as asked, and the same questions cut to their two longest words, as typed in a search box ([bench/hybrid](bench/hybrid)). nDCG@10, and the difference from vector search alone where it's significant (p < 0.05):

| | Spanish | Spanish, 2 words | German | German, 2 words | French | French, 2 words |
|---|---|---|---|---|---|---|
| Keyword: this package's FTS5 search | 0.576 | 0.255 | 0.420 | 0.232 | 0.376 | 0.178 |
| Vector: `bge-m3` | 0.801 | 0.333 | 0.779 | 0.394 | 0.764 | 0.387 |
| `fuseRankings()`, defaults | 0.757 (-0.044) | 0.366 (+0.034) | 0.631 (-0.148) | 0.403 | 0.610 (-0.155) | 0.342 (-0.045) |
| `fuseRankings()`, keyword weight 0.25, k 10 | 0.810 (+0.009) | 0.349 (+0.016) | 0.772 | 0.410 (+0.015) | 0.757 | 0.385 |

- **With `bge-m3`, keyword search adds little.** At keyword weight 0.25 and k 10, merging beat vector search alone in three tests, by 0.009 to 0.016, and didn't differ significantly in the other three. Of the 28 settings tried, it's the only one never significantly worse in any test. It's also the grid's lowest keyword weight and lowest k: on full questions, scores rose steadily as the keyword weight and k fell, so a lower setting might do better still.
- **It was chosen after seeing the results, so its scores here are optimistic.** In 2-fold cross-validation over each test's questions, a keyword weight of 0.25 was chosen in all 6 folds on full questions, with k 10 each time, and in 3 of the 6 on two words.
- **The defaults helped only in Spanish on two words**, where keyword search came closest to vector search. There the recommended setting gives up half their gain: 0.349 against 0.366 (p 0.014). Merging two lists equally helps when they're about as good; elsewhere vector search was far better.
- **The keyword search measured**: for full questions, `{ mode: 'any', stopWords }` with the title weighing 5 times the body; for two words, the defaults, every word required. A long question in the default mode finds little, and the merged list is then mostly the vector one.
- **What it doesn't test.** MIRACL's questions are natural-language questions, where vectors do well, and `bge-m3` was fine-tuned on MIRACL's training data in Spanish and French (German has none). Keyword search earns more on names, codes and rare words, and against a smaller embedding model; neither is measured here.

## Where it runs

Anywhere JavaScript runs in front of SQLite with FTS5, PostgreSQL 14 or later, MySQL 8.4 or later, or MariaDB 10.11 or later.

In CI, the built package is tested with FTS5 in `node:sqlite` on Node 22, 24 and 26, `better-sqlite3`, `bun:sqlite` on Bun, `node:sqlite` on Deno, D1 and Durable Object SQLite in workerd through Miniflare, and a browser (Chrome, with SQLite's official WebAssembly build). Each runs the same checks: every language's output against Node's, and the table helpers, from a table created by a migration to upgrading its stems, highlighting and correcting typos. Each release is also installed back from JSR with Deno and Bun, and every language's output checked against Node's again.

On Cloudflare, the same checks run against a real D1 database, through the stage Worker in [examples/d1-demo](examples/d1-demo), which is also a working example of search on D1, with search as you type and "Showing results for …".

PostgreSQL has its own entry point, tested in CI on PostgreSQL 14 and 19 and on PGlite: see [PostgreSQL](#postgresql). So do MySQL and MariaDB, tested in CI on MySQL 8.4 and MariaDB 10.11 and 11.8: see [MySQL and MariaDB](#mysql-and-mariadb). MongoDB and in-memory engines such as MiniSearch are planned too ([#9](https://github.com/mmcintosh/fts5-stem/issues/9)).

## What's next

The alphas so far cover:

- vendored, verified stemmers, and the analyzer;
- seven more languages, with stemmers ported from Lucene and Orama;
- Chinese, Japanese and Thai, split into words;
- Slovak, ported from Wikimedia; Croatian, Bosnian and Malay through related stemmers; and twelve languages searched as written;
- the FTS5 helpers, with default weights measured in fourteen languages;
- search box syntax, search as you type, stop words and highlighting;
- migrations and upgrades, with ready-made runners, rebuilds that go on from where they stopped, and a version for each language's stems;
- choosing the language of untagged rows and queries, from a detector's scores;
- correcting typos, from a list of the table's own words;
- synonyms, from your own lists;
- PostgreSQL, MySQL and MariaDB, with the same rows found as in FTS5;
- the runtime matrix, and test vectors for ports;
- releases on npm and JSR, with provenance;
- hybrid search, merging keyword and vector rankings;
- the API reviewed as a whole and made consistent across the three engines, ahead of a beta.

Potential future improvements, each tracked in an issue:

- Compound splitting for German, Dutch, Swedish, Finnish and Norwegian ([#1](https://github.com/mmcintosh/fts5-stem/issues/1)).
- MongoDB, and in-memory engines such as MiniSearch and Orama ([#9](https://github.com/mmcintosh/fts5-stem/issues/9)).

[All open issues](https://github.com/mmcintosh/fts5-stem/issues).

## How it compares

| | This package | FTS5 `porter` | `snowball-stemmers` (npm) | SQLite C extensions | PostgreSQL text search |
|---|---|---|---|---|---|
| Needs no SQLite extension (D1, Durable Objects) | ✓ | ✓ | ✓ | ✗ | ✗ |
| Languages | 61, 46 of them stemmed | English only | 23 | Snowball's | Snowball's |
| Matches upstream Snowball 3.2.1 | ✓, verified | n/a | ✗, an older release (Dutch differs on 45.76% of words, Romanian on 15.18%) | depends on the build | depends on the version |
| Languages kept apart in one table | ✓, tagged stems | ✗ | ✗ | ✗ | per configuration |

## Contributing

Bug reports, fixes and new languages are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Please report security vulnerabilities privately, as [SECURITY.md](SECURITY.md) describes.

## License

MIT © Mark McIntosh. The pictures in the [playground example](examples/playground/PHOTOS.md) are not covered by it; they are not part of the published package.

The Snowball stemmers are generated from [Snowball](https://snowballstem.org) and are under the BSD 3-Clause licence; their notice ships with them. This package is not affiliated with or endorsed by the Snowball project.

The stemmers ported from [Apache Lucene](https://lucene.apache.org), [Wikimedia's search](https://github.com/wikimedia/search-extra) and [Orama](https://github.com/oramasearch/orama) are under the Apache License 2.0; the licence and a NOTICE ship with them. The Slovak stemmer's suffixes come from [stemm-sk](https://github.com/mrshu/stemm-sk), under the MIT License, whose notice ships with it too. This package is not affiliated with or endorsed by any of these projects.

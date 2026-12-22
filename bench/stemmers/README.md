# Stemmers from outside Snowball

Eight languages use a stemmer that Snowball doesn't have. Six are ported from Apache Lucene's analyzers, Slovak from Wikimedia's search, and Slovenian from Orama. This folder records where each comes from, how the ports are checked against upstream, and how well each one groups the forms of a word.

## Where they come from

| Language | Code | Ported from | Upstream version | Licence |
|---|---|---|---|---|
| Albanian | `sq` | Lucene `AlbanianAnalyzer`: `AlbanianNormalizer` (with `cwords.txt`) and `AlbanianLightStemmer` | Lucene main, commit 3de32d4 (in no release yet) | Apache-2.0 |
| Bengali | `bn` | Lucene `BengaliAnalyzer`: `IndicNormalizer`, `BengaliNormalizer`, `BengaliStemmer` | Lucene 10.6.1 | Apache-2.0 |
| Bulgarian | `bg` | Lucene `BulgarianStemmer` | Lucene 10.6.1 | Apache-2.0 |
| Galician | `gl` | Lucene `GalicianStemmer` (RSLP, with `galician.rslp`) | Lucene 10.6.1 | Apache-2.0 |
| Latvian | `lv` | Lucene `LatvianStemmer` | Lucene 10.6.1 | Apache-2.0 |
| Slovak | `sk` | Wikimedia's `SlovakStemmer` (`opensearch-extra-analysis-slovak`), after Lucene's `LowerCaseFilter`, as Wikimedia's documentation chains it. It is based on Lucene's Czech light stemmer, with Slovak suffixes from [stemm-sk](https://github.com/mrshu/stemm-sk) (MIT) | search-extra commit 0202434 | Apache-2.0, and MIT for the suffixes |
| Slovenian | `sl` | Orama's Slovenian light stemmer, `packages/stemmers/lib/sl.js` | Orama commit f350490 (in no release of `@orama/stemmers` yet) | Apache-2.0 |
| Telugu | `te` | Lucene `TeluguAnalyzer`: `IndicNormalizer`, `TeluguNormalizer`, `TeluguStemmer` | Lucene 10.6.1 | Apache-2.0 |

Each Lucene port, and the Slovak one, is the analyzer's whole chain after its tokenizer: lowercasing, normalizers and the stemmer, with stop words left to this package. The ports are in [src/ported](../../src/ported), with the Apache licence and a NOTICE that ship in `dist/`; the NOTICE also carries stemm-sk's MIT licence. Each file says which upstream files it follows.

Two of the eight aren't in an upstream release yet. Albanian is on Lucene's main branch, due in Lucene 11, and Slovenian is on Orama's main branch. The ports follow pinned commits, and the weekly check (below) says when upstream moves on.

Sorani Kurdish, which Lucene also has, was left out. On UniMorph's hand-checked Sorani list (997 entries), a port of Lucene's stemmer scored F1 84.9, below simply keeping the first five letters (86.9).

## How the ports are checked

[tools/vendor-ported.mjs](../../tools/vendor-ported.mjs) runs upstream itself, with Java 21 and the pinned Lucene jars (for Albanian, Lucene main's sources compiled against them; for Slovak, Wikimedia's `SlovakStemmer.java`, behind Lucene's `StandardTokenizer` and `LowerCaseFilter`), and Orama's file. Every download is pinned by its SHA-256. It checks:

- every word of [test/fixtures/ported-sample.json](../../test/fixtures/ported-sample.json): about 1,000 per language, real words from upstream's tests and random words made to reach every rule (both cases, other scripts, digits);
- every word of Lucene's own Galician and Albanian test vocabularies: 9,416 and 45,687 words;
- the tables generated from upstream files (`galician.rslp`, `cwords.txt`), and the Java 21 character tables the ports use for lowercasing and digits, for every code point.

The ports match on all of them. The [Ported stemmers](../../.github/workflows/ported.yml) workflow repeats this weekly and on any change to the ports, and fails when Lucene releases a newer version or Wikimedia's or Orama's stemmer changes.

Without Java, [test/ported.test.ts](../../test/ported.test.ts) checks the ports against the fixture, and against the single-word assertions of upstream's own unit tests for these languages, Lucene's and for Slovak Wikimedia's ([test/fixtures/lucene-tests.json](../../test/fixtures/lucene-tests.json), with the stems as the tests write them). All pass:

| Language | Upstream's test assertions that apply | Left out |
|---|---|---|
| Albanian | 822 of the whole chain, 56 of the normalizer alone, 6 of the stemmer alone, 2 of the chain before the stemmer | 38 multi-word, and stop word, keyword, empty and random-data tests |
| Bengali | 19 of the whole chain, 17 of the normalizer, 1 of the stemmer, 1 of the chain before it | 1 multi-word, 2 empty, 2 random-data |
| Bulgarian | 107 | 6 multi-word, 1 empty, 1 random-data |
| Galician | 4, plus the 9,416-word vocabulary | 7 of a different stemmer (GalicianMinimalStemmer), and keyword, stop word, empty and random-data tests |
| Latvian | 175 | 1 multi-word, 1 stop word, 1 keyword, 1 empty, 1 random-data |
| Slovak | 43 of the stemmer (all of `SlovakStemmerTest`), 3 of lowercasing and the stemmer | 2 that add a stop word filter or ASCII folding, and 4 through OpenSearch |
| Telugu | 4 of the whole chain, 4 of the normalizer, 3 of the stemmer, 4 of the chain before it | 1 multi-word, 1 keyword, 2 empty, 1 random-data |

Albanian's 45,687-word vocabulary tests the stemmer without the normalizer, so only 38,604 of its words test the whole chain; the port matches Lucene's analyzer on all of them.

Slovenian has no unit tests of its stemmer upstream, only a sentence through Orama's tokenizer, which folds accents first, so it doesn't apply. The port is Orama's file with its export renamed, and the check above compares the two on every fixture word.

The analyzer finds words its own way (src/normalize.ts) and lowercases them before the stemmer, so a word Lucene's tokenizer would split, such as an abbreviation ending in a dot, can be treated differently. The stemmer itself is upstream's.

## How well they group the forms of a word

`node bench/stemmers/quality.mjs` (after `./fetch.sh` and `pnpm build`) scores each stemmer on two kinds of gold data, fetched at pinned commits and only read here:

- [UniMorph](https://unimorph.github.io): every inflected form of each dictionary word, each counted once (CC BY-SA 3.0; Slovak's is CC BY-NC-SA 4.0). Galician has no UniMorph data. Slovak's has 28 million forms, so 1 word in 50 is scored, as 1 in 20 is for Spanish.
- [Universal Dependencies](https://universaldependencies.org) treebanks: running text, each form weighted by how often it occurs. The Bengali treebank is tiny and the Telugu one has no lemmas, so those two have no UD score.

Forms of one word are forms that share a lemma. The score is B-cubed F1: for each form, precision is the share of the forms with the same stem that are forms of its word, and recall the share of its word's forms that get its stem. The baselines are no stemming and the first five letters. Spanish, Hindi and Ukrainian, which the package stems with Snowball, are there for comparison, and Serbian beside Croatian (below). Full output, with precision and recall: [results/quality.txt](results/quality.txt).

F1, all forms (nouns and adjectives / verbs in brackets):

| Language | UniMorph: no stemming | first 5 | stemmer | UD: no stemming | first 5 | stemmer |
|---|---|---|---|---|---|---|
| Albanian | 10.8 | 81.3 | **86.7** (95.6 / 86.6) | 84.8 | 86.7 | **88.4** (94.1 / 83.9) |
| Bengali | 7.5 | 37.0 | **42.3** (43.0 / 42.2) | | | |
| Bulgarian | 12.0 | **81.2** | 50.7 (89.7 / 25.8) | 67.9 | 79.8 | **86.9** (93.3 / 64.2) |
| Galician | | | | 75.8 | 79.1 | **84.7** (89.8 / 86.7) |
| Latvian | 16.2 | 64.0 | **82.9** (89.4 / 18.5) | 50.9 | 75.6 | **86.2** (97.1 / 52.7) |
| Slovak | 11.4 | **63.7** | 40.7 (46.4 / 14.5) | 63.8 | 78.7 | **83.2** (86.9 / 70.7) |
| Slovenian | 18.2 | 75.3 | **83.3** (86.2 / 29.1) | 56.0 | 74.5 | **90.5** (94.7 / 78.5) |
| Telugu | 19.7 | **85.2** | 33.2 (verbs 36.2) | | | |
| Spanish (Snowball) | 13.5 | **85.2** | 60.3 (97.7 / 49.7) | 75.3 | 80.1 | **88.6** (91.8 / 87.1) |
| Hindi (Snowball) | 16.6 | 30.2 | **91.6** (verbs only) | 85.3 | 84.6 | **92.8** (96.3 / 78.2) |
| Ukrainian (Snowball) | 18.9 | 78.9 | **91.3** (93.7 / 62.6) | 65.6 | 76.6 | **88.1** (93.6 / 81.3) |
| Croatian (Snowball's Serbian) | 13.9 | 67.1 | **74.3** (78.8 / 65.4) | 58.8 | 78.2 | **89.8** (92.7 / 80.4) |
| Serbian (Snowball) | | | | 62.6 | 81.4 | **91.1** (94.1 / 80.0) |

How to read it:

- These are light stemmers. They join the forms of nouns and adjectives well, and join far fewer of a verb's forms: Bulgarian, Latvian and Slovenian verbs score 19 to 29 on UniMorph. They rarely join forms of different words: precision on all forms is 85 to 100, except Galician in running text (77.8).
- A dictionary counts every verb form once, and verbs have many: over two thirds of Bulgarian's UniMorph forms are verbs, so its all-forms score falls below the first five letters. Running text weights forms by use, and there Bulgarian scores 86.9, above both baselines and close to Spanish's 88.6. Snowball's Spanish stemmer shows the same pattern.
- Slovak's UniMorph list (converted from [MorfFlex SK](https://lindat.cz/repository/xmlui/handle/11234/1-3277)) is the largest by far: 28.4 million entries for 366,000 words, about 78 each, many of them rare. The stemmer joins a quarter of a word's forms (recall 25.6), below the first five letters, as for Bulgarian. In running text it scores 83.2, above both baselines, with precision 96.9. For comparison, the script also runs two related languages' stemmers on the Slovak data: Snowball's Czech stemmer does as well on running text (83.3) but worse on the dictionary (30.7), and Orama's Slovenian one worse on both (79.1 and 29.4). Wikimedia's was written for Slovak.
- On Telugu's 1,156 UniMorph forms, the stemmer joins few of a word's forms (recall 19.9), far fewer than the first five letters do. Bengali's dictionary has 2,847 forms. Both score better on real search: see below.

## Croatian, Bosnian and Malay: a related language's stemmer

Three languages use the stemmer of a closely related one, as Bokmål and Nynorsk use Norwegian's. Their stems carry that language's tag (`sr`, `id`), so a table holding both languages finds each in the other.

- **Croatian and Bosnian** use Snowball's Serbian stemmer, which is itself based on a Croatian stemmer (Ljubešić and Pandžić). It turns ijekavian spellings into ekavian ones (mlijeko and mleko get one stem) and Cyrillic into Latin. Wikipedia's search likewise stems Bosnian, Croatian and Serbian with one Serbian stemmer (its own). The table above scores it on Croatian: UniMorph's Serbo-Croatian forms in Latin script (263,000), and the Croatian SET treebank. In running text it scores 89.8, close to its 91.1 on the Serbian SET treebank. There is no Bosnian treebank or UniMorph list to measure on.
- **Malay** uses Snowball's Indonesian stemmer. The two languages share their affixes, and Snowball's maintainer thinks the stemmer probably suits Malay ([snowballstem/snowball#273](https://github.com/snowballstem/snowball/issues/273)). Wikipedia's search stems Malay with Lucene's Indonesian analyzer. Malay has no UniMorph list or treebank, so it is scored on [MALINDO Morph](https://github.com/matbahasa/MALINDO_Morph) (CC BY 4.0), a list of Malay and Indonesian forms with their roots, each form once:

| MALINDO Morph | Forms | No stemming | First 5 | Indonesian stemmer |
|---|---|---|---|---|
| Checked entries, all sources | 144,128 | 79.4 | 58.8 | **88.5** (precision 94.9) |
| Malay sources only | 3,311 | 82.5 | 77.4 | **87.4** (precision 99.1) |

The Malay-only set is small, and much of it is regional Malay.

## Measured on MIRACL

Bengali and Telugu have MIRACL questions, measured as for the other languages ([bench/miracl](../miracl)). nDCG@10 on the dev questions, default weights against exact words only:

| Language | Passages | Dev questions | Exact words only | FTS5 `porter` | This package, default weights |
|---|---|---|---|---|---|
| Bengali | 0.30M, all | 411 | 0.418 | 0.417 (−0.2%, not significant) | **0.469** (+12.2%) |
| Telugu | 0.52M, all | 828 | 0.428 | 0.412 (−3.7%, not significant) | **0.455** (+6.3%) |

Both gains are significant (p < 0.001, paired randomization test). `porter` leaves these scripts as they are, so it scores as exact words do. The full output is in [bench/miracl/results](../miracl/results) (`bn.txt`, `te.txt`), from package commit be4eb90.

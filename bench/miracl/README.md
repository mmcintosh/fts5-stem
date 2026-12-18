# MIRACL benchmark

Measures how much this package's stems improve FTS5 ranking, on [MIRACL](https://github.com/project-miracl/miracl): real questions with human relevance judgments over Wikipedia passages, in 18 languages (Zhang et al., "MIRACL: A Multilingual Retrieval Dataset Covering 18 Diverse Languages", TACL 2023). The default weights of `rank()` come from here.

## What it compares

Every passage is indexed in `node:sqlite` in up to five FTS5 tables:

| Table | Columns | Tokenizer | Built |
|---|---|---|---|
| `docs` | title, body, title_stem, body_stem | this package's (`TOKENIZER`) | always |
| `porter` | title, body | FTS5's `porter` | always |
| `plain` | title, body | default `unicode61` | with `PLAIN=1` |
| `fold` | as `docs`, but the stem columns also hold the stem of each word without its accents, where that differs | this package's | with `FOLD=1` |

For each question, it scores a grid of `bm25()` weightings:
- exact words only;
- stems only;
- exact words plus stems, at 3 by 4 weight combinations;
- `porter`;
- the default tokenizer;
- the accent-free variant.

The title always weighs 5 times the body, and the grid varies the scale of each part and the balance between them. The query is an OR of the question's words, each word matching as itself or as its stem.

**Choosing and reporting.**
- Weights are chosen on MIRACL's train questions (a seeded sample of 600) and reported on its dev questions, which the choice never saw. A language without a train split is flagged: its choice is made on dev and is optimistic.
- Scores are nDCG@10 and Recall@100.
- Each comparison gives the mean difference, a 95% bootstrap interval (10,000 resamples), and a two-sided paired randomization test (20,000 sign flips). Every random generator has a fixed seed.

**One query for the whole grid.** FTS5's `bm25()` weights multiply a column's term counts, so a weight of 0 makes a column's matches count for nothing. A row's score under the combined query with weight 0 on the stem columns therefore equals its score under an exact-only query, and rows only stems matched score 0 and are dropped. So one query per question and table scores every weighting at once. `check-equivalence.mjs` confirms this on real questions: the top 100 scores must be identical.

**Accent-free questions**. `QUERY_FOLD=1` strips Latin accents from every question before searching, as a user typing without them would. It writes `results/LANG-qfold.*`.

**Stop words**. `STOP=1` leaves the package's stop words for the language out of every question, as `match()` does with `stopWords`, keeping them all if the question has nothing else. It writes `results/LANG-stop.*`.

## Running it

Node 22.5 or later, `curl`, `gzip`, and disk for the data (from tens of MB to a few GB per language) and the index (about 6 GB per million passages with all tables).

```sh
pnpm build                                 # the harness uses dist/
bench/miracl/fetch.sh es 10                # Spanish: every judged passage plus 1 in 10 others
FOLD=1 node bench/miracl/build.mjs es      # index (PLAIN=1 for the default-tokenizer table)
WORKERS=4 node bench/miracl/run.mjs es     # writes bench/miracl/results/es.json and es.txt
QUERY_FOLD=1 WORKERS=4 node bench/miracl/run.mjs es
STOP=1 WORKERS=4 node bench/miracl/run.mjs es
node bench/miracl/strategy.mjs es          # query strategies: results/es-strategy.*
node bench/miracl/check-equivalence.mjs es 10
```

Data and indexes go to `bench/miracl/work/`, which git ignores (`MIRACL_WORK` to change it). `pnpm bench:smoke` runs the whole pipeline on a tiny made-up corpus; CI runs it on every change.

**Data.**
- `fetch.sh` downloads from Hugging Face, pinned to fixed revisions of [miracl/miracl](https://huggingface.co/datasets/miracl/miracl) and [miracl/miracl-corpus](https://huggingface.co/datasets/miracl/miracl-corpus) (both Apache 2.0). So reruns see the same data. Nothing from MIRACL is stored in this repository.
- Large corpora are sampled: every passage judged for a dev or train question, plus 1 in N of the others, chosen by the CRC-32 of the passage id, so the sample is the same every time.
- Sampling raises absolute scores, and probably flatters changes that add matches. Compare the rows of one language, not languages with each other.

**Reproducing.** Each results file records:
- the package commit and analyzer version that built the index;
- the tokenizer, the passage count, the questions used, and every question's score in every configuration.

## Results

Fourteen languages, with this package's analyzer and tokenizer, in four runs:
- Spanish, French and Hindi on 2026-12-05 and 06, with analyzer `fts5-snowball-2` (until 0.1.0 the package was called fts5-snowball, and its analyzer versions with it), package commit 7c1bbae. That analyzer didn't yet index accent-free stems; the `fold` table stood in for them.
- Arabic, German, English, Persian, Finnish and Indonesian on 2026-12-14 and 15, with analyzer `fts5-stem-3`, package commit 68c3c96. Their `docs` table holds the accent-free stems, so there is no `fold` table.
- Chinese, Japanese and Thai on 2026-12-17, with analyzer `fts5-stem-3` and `Intl.Segmenter` in Node 24, package commit a562c18. Their stem columns hold the words the text is split into; see the end of this section.
- Bengali and Telugu on 2026-12-18, with analyzer `fts5-stem-3` and the stemmers ported from Lucene, package commit be4eb90; see the end of this section.

Each language's full output is in `results/`: `LANG.txt` and `LANG.json`, `-qfold` for questions typed without accents, and `-stop` with stop words left out. `node bench/miracl/compare.mjs` prints the comparisons below.

dev nDCG@10:

| Language | Passages | Dev questions | Exact (best scale) | Exact + stems, chosen on train | Exact 1 + stem 4 (the default) |
|---|---|---|---|---|---|
| Arabic | 2,061,414, all | 2,896 | 0.376 | 0.420 (exact 0.5 + stem 8) | 0.423 |
| English | 1,061,107 of 32.9M | 799 | 0.489 | 0.517 (exact 0.5 + stem 8) | 0.516 |
| Finnish | 1,883,509, all | 1,271 | 0.440 | 0.487 (exact 1 + stem 8) | 0.481 |
| French | 988,759 of 14.6M | 343 | 0.263 | 0.295 (exact 1 + stem 8) | 0.292 |
| German | 1,060,684 of 15.9M | 305 | 0.310 | 0.355 (exact 0.5 + stem 8, chosen on dev) | 0.349 |
| Hindi | 506,264, all | 350 | 0.364 | 0.409 (exact 1 + stem 8) | 0.418 |
| Indonesian | 1,446,315, all | 960 | 0.321 | 0.356 (exact 1 + stem 8) | 0.346 |
| Persian | 2,207,172, all | 632 | 0.277 | 0.285 (exact 4 + stem 0.5) | 0.281 |
| Spanish | 1,061,397 of 10.4M | 648 | 0.423 | 0.470 (exact 0.5 + stem 8) | 0.469 |

- **Default weights**. Exact 1 + stem 4 against equal weights (exact 1 + stem 1, the earlier default): Spanish +0.034, French +0.032, Hindi +0.032, Arabic +0.036, English +0.028, Finnish +0.031, Indonesian +0.042, each p < 0.001; German +0.020 (p 0.003), Persian +0.012 (p 0.022). Against the weighting chosen on train, it is higher in Hindi (+0.009, p 0.026) and lower in Finnish (-0.006) and Indonesian (-0.009), both p < 0.001; the other six don't differ significantly.
- **Stems at 4 or 8 times**. Exact 1 + stem 8 against the default: Indonesian +0.009, Arabic +0.007, Finnish +0.006 (each p < 0.001), Hindi -0.009 (p 0.026), Persian -0.008 (p 0.006), and no significant difference in the other four. Averaged over the nine languages, the default scores 0.397 and the best weighting in the grid 0.398, so one default for all of them stays at 4.
- **Persian**. Stems make no significant difference at any weighting chosen here (the default +0.004, p 0.57), and stems alone score 0.263 against 0.277 for exact words (p 0.08). Leaving stop words out raises the default to 0.291, not significantly (p 0.13).
- **Accent-free stems**. At the default weights, the `fold` table against `docs`: Spanish questions typed without accents rise from 0.457 to 0.469 (p < 0.001). French typed without accents: +0.003 (p 0.41), since French stems differ only by accents, which FTS5 already folds. Questions with accents: -0.001 and -0.002 (p 0.76, p 0.54). In Spanish, the `fold` table was 1.5% larger. Since `fts5-snowball-3` the analyzer itself indexes these stems, so with the current package `docs` already holds them; reproduce this comparison at commit 7c1bbae.
- **Tokenizer**. Hindi exact words with the `categories` option against the default tokenizer: -0.006 (p 0.65). The option matters for stems, which it keeps whole, not for exact words.
- **`porter`.** Against exact words: Spanish +0.034 (p < 0.001). No significant difference in French (+0.009, p 0.32), German (+0.011, p 0.17), English (+0.011, p 0.10) and Persian (+0.004, p 0.17), or in Hindi, Arabic, Finnish and Indonesian (0.002 or less).
- **Stop words**. Leaving them out of the question, at the default weights: Hindi -0.019 and Arabic -0.014 (both p < 0.001), Finnish +0.006 (p 0.011). Not significant: Spanish -0.001 (p 0.91), French +0.006 (p 0.39), German +0.008 (p 0.30), English +0.006 (p 0.29), Persian +0.010 (p 0.13), Indonesian +0.002 (p 0.40). Exact words alone lose as much in Arabic (-0.014, p < 0.001) and somewhat less in Hindi (-0.012, p 0.05). The runs with stop words left out took a half to a twentieth of the time, but on a shared machine; [bench/d1-speed](../d1-speed) measures speed properly.

**Query strategies**, in Spanish, French and Hindi, 2026-12-06. `strategy.mjs` runs each dev question through the package's own `match()` and `rank()` (title weighted 5, default stem weight), in four ways:
- any word;
- all words;
- all words, then any word: when all words finds fewer than 10, the any-word results it didn't find follow its own;
- all words, or else any word: when all words finds fewer than 10, the any-word results instead.

Each runs with and without stop words. dev nDCG@10, and in brackets the difference from any word with the same stop word setting:

| | Spanish | French | Hindi |
|---|---|---|---|
| Any word | 0.464 | 0.290 | **0.414** |
| All words | 0.061 (-0.403) | 0.022 (-0.269) | 0.005 (-0.409) |
| All words, then any word | 0.437 (-0.027) | 0.272 (-0.019) | 0.411 (-0.003) |
| All words, or else any word | 0.457 (-0.007) | 0.284 (-0.007) | 0.413 (-0.001) |
| Any word, stop words left out | **0.462** | **0.296** | 0.394 |
| All words, stop words left out | 0.176 (-0.287) | 0.133 (-0.163) | 0.032 (-0.363) |
| All words, then any word, stop words left out | 0.444 (-0.019) | 0.292 (-0.004) | 0.389 (-0.005) |
| All words, or else any word, stop words left out | 0.453 (-0.010) | 0.296 (-0.000) | 0.394 (-0.001) |

- **All words alone finds too little for a whole question**: Spanish found anything for 223 of 648 questions (370 with stop words left out), French 82 of 343, Hindi 25 of 350.
- **Neither combination beats any word.** Putting the all-words matches first is worse in Spanish and French (p < 0.001 and p 0.001 without stop words), since `bm25()` already ranks rows with more of the words higher. All words "or else" any word is within 0.01, and saves little time, because all words rarely fills a page: Spanish needed the second query for 521 of 648 questions with stop words left out, and the two queries together took a median 68 ms on D1 against 74 ms for any word alone ([bench/d1-speed](../d1-speed)).
- **Any word with stop words left out is the strategy for questions on large tables** in Spanish and French: as good as with every word, and on D1 24 times faster. In Hindi, leave the stop words in: 0.414 against 0.394.
- `run.mjs` builds its own query rather than calling `match()`, so its scores differ slightly: 0.468 in Spanish for the same table and weights, against 0.464 here.

**Chinese, Japanese and Thai**, split into words. In the `docs` table, the text columns hold the text as written, and the stem columns the words `Intl.Segmenter` splits it into. As `match()` does, the query looks for each stretch of text between spaces and punctuation as typed in the text columns, and for its words in the stem columns. So `exact 1` is a search without the language. dev nDCG@10:

| Language | Passages | Dev questions | Exact 1 | Stems alone (stem 2) | Exact 1 + stem 4 (the default) | Chosen on train |
|---|---|---|---|---|---|---|
| Chinese | 998,463 of 4.9M | 393 | 0.002 | 0.295 | 0.290 | 0.297 (exact 4 + stem 2) |
| Japanese | 1,025,707 of 7.0M | 860 | 0.080 | 0.459 | 0.453 | 0.453 (exact 1 + stem 4) |
| Thai | 542,166, all | 733 | 0.183 | 0.468 | 0.474 | 0.477 (exact 4 + stem 4) |

- The default against exact 1: +0.289, +0.373 and +0.290, each p < 0.001. Against the weighting chosen on train: Chinese -0.007 (p 0.27), Thai -0.003 (p 0.37), so the default stays. Recall@100 rises from 0.014 to 0.711 in Chinese, 0.210 to 0.902 in Japanese, 0.471 to 0.881 in Thai.
- `porter` is no better than exact words in any of the three (Japanese -0.006, p 0.003).
- Chinese is sampled at 1 in 5, Japanese at 1 in 7.
- A first run of these three looked for each split word in the text columns too, which `match()` never does: there such a word is found only where it stands alone between punctuation, which is rare, so `bm25()` overrated it and exact words seemed to lower the score. `run.mjs` now builds the query as `match()` does.

**Bengali and Telugu**, with stemmers ported from Lucene ([bench/stemmers](../stemmers)), on every passage. dev nDCG@10:

| Language | Passages | Dev questions | Exact (best scale) | `porter` (best scale) | Exact 1 + stem 4 (the default) | Chosen on train |
|---|---|---|---|---|---|---|
| Bengali | 297,265, all | 411 | 0.418 | 0.417 | 0.469 | 0.470 (exact 1 + stem 8) |
| Telugu | 518,079, all | 828 | 0.428 | 0.412 | 0.455 | 0.465 (exact 2 + stem 8) |

- The default against exact words: Bengali +0.052, Telugu +0.027, both p < 0.001. Recall@100 rises from 0.807 to 0.897 and from 0.846 to 0.875.
- Against equal weights (exact 1 + stem 1): +0.036 and +0.045, both p < 0.001. Against the weighting chosen on train: Bengali -0.001 (p 0.69), Telugu -0.010 (p 0.033). Telugu does a little better with stems weighted 8 times (exact 1 + stem 8: +0.007, p 0.021), as Arabic, Finnish and Indonesian do; Bengali doesn't (+0.001, p 0.69). The default stays the same for every language.
- `porter` is no better than exact words: Bengali -0.001 (p 0.94), Telugu -0.016 (p 0.13).

An earlier pilot (2026-12-04) used a different analyzer and the default tokenizer. The results above replace it.

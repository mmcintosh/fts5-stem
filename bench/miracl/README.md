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

Round 2, with this package's analyzer (`fts5-snowball-2`: until 0.1.0 the package was called fts5-snowball, and its analyzer versions with it; package commit 7c1bbae) and tokenizer, 2026-12-05 and 06. Each language's full output is in `results/`: `LANG.txt` and `LANG.json`, `-qfold` for questions typed without accents, and `-stop` with stop words left out. `node bench/miracl/compare.mjs` prints the comparisons below.

dev nDCG@10:

| Language | Passages | Dev questions | Exact (best scale) | Exact + stems, chosen on train | Exact 1 + stem 4 (the default) |
|---|---|---|---|---|---|
| Spanish | 1,061,397 of 10.4M | 648 | 0.423 | 0.470 (exact 0.5 + stem 8) | 0.469 |
| French | 988,759 of 14.6M | 343 | 0.263 | 0.295 (exact 1 + stem 8) | 0.292 |
| Hindi | 506,264, all | 350 | 0.364 | 0.409 (exact 1 + stem 8) | 0.418 |

- **Default weights**. Exact 1 + stem 4 against equal weights (exact 1 + stem 1, the earlier default): Spanish +0.034, French +0.032, Hindi +0.032, each p < 0.001. Against the weighting chosen on train, it differs by -0.003 to +0.009, and only Hindi's difference (+0.009, p 0.026) is significant.
- **Accent-free stems**. At the default weights, the `fold` table against `docs`: Spanish questions typed without accents rise from 0.457 to 0.469 (p < 0.001). French typed without accents: +0.003 (p 0.41), since French stems differ only by accents, which FTS5 already folds. Questions with accents: -0.001 and -0.002 (p 0.76, p 0.54). In Spanish, the `fold` table was 1.5% larger. Since `fts5-snowball-3` the analyzer itself indexes these stems, so with the current package `docs` already holds them; reproduce this comparison at commit 7c1bbae.
- **Tokenizer**. Hindi exact words with the `categories` option against the default tokenizer: -0.006 (p 0.65). The option matters for stems, which it keeps whole, not for exact words.
- **`porter`.** Spanish +0.034 over exact words (p < 0.001); French +0.009 (p 0.32); Hindi +0.002 (p 0.91), as it doesn't stem Hindi.
- **Stop words**. Leaving them out of the question, at the default weights: Spanish -0.001 (p 0.91), French +0.006 (p 0.39), Hindi -0.019 (p < 0.001). Exact words alone and `porter` show the same pattern: Spanish -0.005 and -0.007, French +0.001 and +0.011, none significant; Hindi -0.012 and -0.013 (p 0.05 and 0.03). The runs with stop words left out took a half to a twentieth of the time, but on a shared machine; [#23](https://github.com/mmcintosh/fts5-stem/issues/23) measures speed properly.

**Query strategies**, 2026-12-06. `strategy.mjs` runs each dev question through the package's own `match()` and `rank()` (title weighted 5, default stem weight), in four ways:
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

The first round (pilot, 2026-12-04) used a different analyzer and the default tokenizer; its results are in the main README.

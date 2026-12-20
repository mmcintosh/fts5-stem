# Hybrid search benchmark

Measures what merging this package's FTS5 search with a vector search does, with `fuseRankings()`, on [MIRACL](https://github.com/project-miracl/miracl) Spanish: the same questions and passages as [bench/postgres](../postgres) and [bench/mysql](../mysql).

## What it runs

- `embed.mjs LANG` embeds the passages in bench/postgres's FTS5 database, and MIRACL's dev questions, with Workers AI's `@cf/baai/bge-m3`: the multilingual model a site on D1 and Vectorize would use. It calls Workers AI through the Worker in `worker/`, run locally with `npx wrangler dev`, so it uses Wrangler's login and needs no API token, and nothing is deployed. It writes the vectors to `work/`, which git ignores, and carries on where it stopped if it's run again.
- `rank.mjs LANG` searches each dev question that has a relevant passage four ways:
  - **keyword:** the package's FTS5 search, the 100 best by `rank()`, with the title weighing 5 times the body, in `any` mode with stop words left out;
  - **vector:** the 100 passages nearest the question by cosine similarity, found exactly;
  - **`fuseRankings()`:** the two lists merged at the defaults (k 60, equal weights), keyword first and then vector first, and over a grid of k (10 to 100) and keyword weights (0.25 to 4);
  - **score blend:** each list's scores scaled to 0..1, then `a × keyword + (1 − a) × vector`, as Elasticsearch's linear retriever and OpenSearch's normalization processor can do, for a from 0.1 to 0.9.

  For each grid, 2-fold cross-validation over the dev questions chooses the setting: each half chooses for the other, and the scores reported are the out-of-fold ones. It reports nDCG@10 and Recall@100, and each difference against keyword and against vector with a 95% bootstrap interval and a paired randomization test.
- It keeps both searches' results in `work/`; `REUSE=1` scores them again without searching, which skips the minutes the exact vector search takes.
- `SHORT=2` runs both on each question cut to its two longest words, stop words left out, in the question's order: input as a search box gets it. The keyword search then requires both words (`all` mode, the default).

## Running it

```sh
pnpm build
# bench/postgres/rank.mjs es builds the FTS5 database this uses: see bench/postgres.
(cd bench/hybrid/worker && npx wrangler dev)   # in another terminal, logged in with `npx wrangler login`
node bench/hybrid/embed.mjs es
SHORT=2 node bench/hybrid/embed.mjs es
node bench/hybrid/rank.mjs es
SHORT=2 node bench/hybrid/rank.mjs es
```

Workers AI bills the account Wrangler is logged in to. The Spanish passages are about 250,000 passages of 84 words on average, an estimated $0.40 at Workers AI's price for `bge-m3` ($0.012 per million input tokens). The questions cost a fraction of a cent.

## Results

Spanish, on 2026-12-20: 249,591 passages, 648 dev questions (643 with two words or more), `bge-m3` through Workers AI, `node:sqlite` in Node 24. Full output in `results/`.

nDCG@10 (Recall@100):

| | Full questions | Two words |
|---|---|---|
| Keyword: FTS5, the package's search | 0.576 (0.927) | 0.255 (0.378) |
| Vector: `bge-m3` | 0.801 (0.996) | 0.333 (0.615) |
| `fuseRankings()`, defaults: k 60, equal weights | 0.757 (0.997) | 0.366 (0.648) |
| `fuseRankings()`, defaults, vector list first | 0.761 (0.997) | 0.366 (0.648) |
| `fuseRankings()`, k and weights chosen by cross-validation | 0.810 (0.996) | 0.362 (0.648) |
| Score blend, a chosen by cross-validation | 0.819 (0.997) | 0.369 (0.646) |

Against vector alone:

| | Full questions | Two words |
|---|---|---|
| `fuseRankings()`, defaults | -0.044 [-0.059, -0.028], p < 0.001 | +0.034 [+0.018, +0.049], p < 0.001 |
| `fuseRankings()`, defaults, vector list first | -0.040 [-0.055, -0.024], p < 0.001 | +0.033 [+0.018, +0.048], p < 0.001 |
| `fuseRankings()`, cross-validated | +0.009 [+0.003, +0.015], p 0.003 | +0.029 [+0.016, +0.042], p < 0.001 |
| Score blend, cross-validated | +0.018 [+0.010, +0.026], p < 0.001 | +0.036 [+0.023, +0.050], p < 0.001 |

Every merge beat keyword alone, by 0.18 to 0.24 on full questions and 0.11 on two words (p < 0.001). With two words, the keyword search found nothing for 23 of the 643 questions.

**What it shows.**
- On two words, merging helps at the defaults: 0.034 over vector alone and 0.111 over keyword alone. The `fuseRankings()` settings chosen by cross-validation did no better than the defaults.
- On full questions, `bge-m3` alone was hard to beat. The defaults scored 0.044 below it; merging helped only with the keyword list weighing less. Cross-validation chose a keyword weight of 0.25 with k 10 in both halves.
- A keyword weight of 0.5 with k 10, picked on these same questions, so optimistic, matched vector alone on full questions (0.806, +0.005, p 0.31) and kept most of the gain on two words (0.359, +0.026, p < 0.001).
- List order hardly mattered. At equal weights, ties go to the first list; with the vector list first, the defaults scored 0.004 higher on full questions and the same on two words.
- The score blend beat `fuseRankings()` by under a point at its best, and needs both engines' scores on one scale; the package doesn't include it.

**What favours the vectors here.**
- `bge-m3` was fine-tuned on MIRACL's training data, among other sets (Chen et al., 2024, section 3.1). These are MIRACL's dev questions, which are different questions, but the passages and the kind of question are the same.
- MIRACL's questions are natural-language questions. Keyword search earns more on names, codes and rare words than these test.
- Against that, the two-word searches favour keyword search: they keep each question's longest words, which tend to be the rarest, and lower-case them, which costs the vector model the capitals of names.
- A sample of 250,000 passages, not the 10 million of the full Spanish corpus, raises every score. Compare rows with each other, not with MIRACL results elsewhere.

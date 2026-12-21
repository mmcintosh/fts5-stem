# Hybrid search benchmark

Measures what merging this package's FTS5 search with a vector search does, with `fuseRankings()`, on [MIRACL](https://github.com/project-miracl/miracl) in Spanish, German and French: the dev questions, and the sample of about 250,000 passages per language that [bench/postgres](../postgres)'s `rank.mjs` loads into the FTS5 database this uses.

## What it runs

- `embed.mjs LANG` embeds the passages in bench/postgres's FTS5 database, and MIRACL's dev questions, with Workers AI's `@cf/baai/bge-m3`: the multilingual model a site on D1 and Vectorize would use. It calls Workers AI through the Worker in `worker/`, run locally with `npx wrangler@latest dev`, so it uses Wrangler's login and needs no API token, and nothing is deployed. It writes the vectors to `work/`, which git ignores, and carries on where it stopped if it's run again.
- `rank.mjs LANG` searches each dev question that has a relevant passage four ways:
  - **keyword:** the package's FTS5 search, the 100 best by `rank()`, with the title weighing 5 times the body, in `any` mode with stop words left out;
  - **vector:** the 100 passages nearest the question by cosine similarity, found exactly;
  - **`fuseRankings()`:** the two lists merged at the defaults (k 60, equal weights), keyword first and then vector first; at the setting the package's README recommends, keyword weight 0.25 and k 10; and over a grid of k (10 to 100) and keyword weights (0.25 to 4);
  - **score blend:** each list's scores scaled to 0..1, then `a × keyword + (1 − a) × vector`, as Elasticsearch's linear retriever and OpenSearch's normalization processor can do, for a from 0.1 to 0.9.

  For each grid, 2-fold cross-validation over the dev questions chooses the setting: each half chooses for the other, and the scores reported are the out-of-fold ones. It reports nDCG@10 and Recall@100, and each difference against keyword and against vector with a 95% bootstrap interval and a paired randomization test.
- It keeps both searches' results in `work/`; `REUSE=1` scores them again without searching, which skips the minutes the exact vector search takes.
- `SHORT=2` runs both on each question cut to its two longest words, stop words left out, in the question's order: input as a search box gets it. The keyword search then requires both words (`all` mode, the default).

## Running it

```sh
pnpm build
# bench/postgres/rank.mjs LANG builds the FTS5 database this uses: see bench/postgres.
(cd bench/hybrid/worker && npx wrangler@latest dev)   # in another terminal, logged in with `npx wrangler login`
node bench/hybrid/embed.mjs es
SHORT=2 node bench/hybrid/embed.mjs es
node bench/hybrid/rank.mjs es
SHORT=2 node bench/hybrid/rank.mjs es
```

Workers AI bills the account Wrangler is logged in to. Each language's 250,000 passages cost about $0.40 at Workers AI's price for `bge-m3` ($0.012 per million input tokens); the Spanish ones average 84 words. The questions cost a fraction of a cent.

## Results

On 2026-12-20, `bge-m3` through Workers AI, `node:sqlite` in Node 24. Full output in `results/`.

| | Passages | Dev questions | With two words or more | Two words: keyword found nothing for |
|---|---|---|---|---|
| Spanish | 249,591 | 648 | 643 | 23 |
| German | 250,518 | 305 | 304 | 41 |
| French | 250,125 | 343 | 341 | 13 |

nDCG@10 on full questions (Recall@100):

| | Spanish | German | French |
|---|---|---|---|
| Keyword: FTS5, the package's search | 0.576 (0.927) | 0.420 (0.804) | 0.376 (0.900) |
| Vector: `bge-m3` | 0.801 (0.996) | 0.779 (0.989) | 0.764 (0.998) |
| `fuseRankings()`, defaults: k 60, equal weights | 0.757 (0.997) | 0.631 (0.990) | 0.610 (1.000) |
| `fuseRankings()`, defaults, vector list first | 0.761 (0.997) | 0.640 (0.990) | 0.613 (1.000) |
| `fuseRankings()`, keyword weight 0.25, k 10 | 0.810 (0.996) | 0.772 (0.990) | 0.757 (0.999) |
| `fuseRankings()`, k and weights chosen by cross-validation | 0.810 (0.996) | 0.772 (0.990) | 0.757 (0.999) |
| Score blend, a chosen by cross-validation | 0.819 (0.997) | 0.780 (0.990) | 0.768 (1.000) |

nDCG@10 on two words (Recall@100):

| | Spanish | German | French |
|---|---|---|---|
| Keyword: FTS5, the package's search | 0.255 (0.378) | 0.232 (0.377) | 0.178 (0.386) |
| Vector: `bge-m3` | 0.333 (0.615) | 0.394 (0.743) | 0.387 (0.732) |
| `fuseRankings()`, defaults: k 60, equal weights | 0.366 (0.648) | 0.403 (0.774) | 0.342 (0.736) |
| `fuseRankings()`, defaults, vector list first | 0.366 (0.648) | 0.407 (0.774) | 0.352 (0.736) |
| `fuseRankings()`, keyword weight 0.25, k 10 | 0.349 (0.647) | 0.410 (0.769) | 0.385 (0.743) |
| `fuseRankings()`, k and weights chosen by cross-validation | 0.362 (0.648) | 0.416 (0.762) | 0.387 (0.733) |
| Score blend, a chosen by cross-validation | 0.369 (0.646) | 0.417 (0.774) | 0.395 (0.739) |

Against vector alone, with a 95% interval and p:

| | Spanish | Spanish, 2 words | German | German, 2 words | French | French, 2 words |
|---|---|---|---|---|---|---|
| Defaults | -0.044 [-0.059, -0.028], p < 0.001 | +0.034 [+0.018, +0.049], p < 0.001 | -0.148 [-0.182, -0.116], p < 0.001 | +0.009 [-0.018, +0.036], p 0.527 | -0.155 [-0.183, -0.127], p < 0.001 | -0.045 [-0.067, -0.024], p < 0.001 |
| Keyword weight 0.25, k 10 | +0.009 [+0.003, +0.015], p 0.003 | +0.016 [+0.011, +0.022], p < 0.001 | -0.007 [-0.019, +0.005], p 0.222 | +0.015 [+0.004, +0.027], p 0.009 | -0.008 [-0.019, +0.002], p 0.138 | -0.002 [-0.011, +0.006], p 0.629 |
| `fuseRankings()`, cross-validated | +0.009 [+0.003, +0.015], p 0.003 | +0.029 [+0.016, +0.042], p < 0.001 | -0.007 [-0.019, +0.005], p 0.222 | +0.022 [+0.002, +0.042], p 0.034 | -0.008 [-0.019, +0.002], p 0.138 | +0.000 [-0.015, +0.015], p 0.971 |
| Score blend, cross-validated | +0.018 [+0.010, +0.026], p < 0.001 | +0.036 [+0.023, +0.050], p < 0.001 | +0.001 [-0.010, +0.013], p 0.812 | +0.023 [+0.008, +0.038], p 0.003 | +0.004 [-0.004, +0.012], p 0.343 | +0.008 [+0.000, +0.016], p 0.039 |

**What it shows.**
- **Vector search was far stronger than keyword search** in all three languages: by 0.225 to 0.388 on full questions and 0.078 to 0.208 on two words. Merging two lists with equal weights helps when they're about as good, so the defaults did worse than vector alone in four of the six tests, by up to 0.155. They helped only in Spanish on two words, where keyword search came closest.
- **Keyword weight 0.25 with k 10** was the one setting of the grid's 28 never significantly worse than vector alone: better by 0.009 to 0.016 in three tests, and level in three. It was picked after seeing the results, so that's optimistic, but cross-validation chose a keyword weight of 0.25 in 9 of its 12 folds: all 6 on full questions, each with k 10, and 3 of 6 on two words, none with k 10. It's also the grid's lowest keyword weight and lowest k; on full questions, scores rose steadily as the keyword weight and k fell, so a lower setting might do better still. On Spanish two words, where the defaults helped, it gives up half their gain: 0.349 against 0.366, -0.017 (p 0.014). The full grid is in each results file.
- **List order hardly mattered.** At equal weights, ties go to the first list; with the vector list first, the defaults scored 0 to 0.010 higher.
- **The score blend** was at most 0.012 better than `fuseRankings()` cross-validated, and needs both engines' scores on one scale; the package doesn't include it.

**What favours the vectors here.**
- `bge-m3` was fine-tuned on MIRACL's training data, among other sets (Chen et al., 2024, section 3.1): Spanish and French have training questions; German, one of MIRACL's "surprise" languages, has none. These are the dev questions, which are different questions, but the passages and the kind of question are the same.
- MIRACL's questions are natural-language questions. Keyword search earns more on names, codes and rare words than these test, and against a smaller embedding model.
- Against that, the two-word searches favour keyword search: they keep each question's longest words, which tend to be the rarest, and lower-case them, which costs the vector model the capitals of names.
- A sample of about 250,000 passages per language, not the millions of the full corpora, raises every score. Compare rows with each other, not with MIRACL results elsewhere.

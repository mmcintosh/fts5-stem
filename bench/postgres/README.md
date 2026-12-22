# PostgreSQL benchmark

Measures how `definePostgresTable()` ranks and how fast it is, against the FTS5 search table, on the same [MIRACL](https://github.com/project-miracl/miracl) questions and passages as [bench/miracl](../miracl). Both engines find the same rows for a query (the fuzz test in `test/postgres.test.ts` checks that), so the ranking comparison is only about order.

## What it runs

- `rank.mjs LANG` loads the same passages into an FTS5 table (`work/LANG.db`) and a PostgreSQL table (`bench_LANG`): every passage judged for a dev question, and others chosen by a hash of their id, up to `PASSAGES` (default 250,000). Then it searches each dev question that has a relevant passage, in `any` mode with the language's stop words left out, with the title weighing 5 times the body. It scores FTS5's `bm25` with the package's default weights, and 13 PostgreSQL rankings: `ts_rank` and `ts_rank_cd`, with stems weighing 1 or 4 times the words, and several normalizations. It reports nDCG@10 and Recall@100, and each difference against FTS5 with a 95% bootstrap interval and a paired randomization test. `REUSE=1` ranks on the tables a run before loaded.
- `speed.mjs LANG` times the 10 best rows by `rank()` for every dev question, in `all` and `any` mode, on the tables `rank.mjs` loaded. Each question runs once to warm the caches, then once measured. PostgreSQL's times include the round trip to the server, on the same machine.

## Running it

```sh
pnpm build
bench/miracl/fetch.sh es 10
docker run -d --name pg-bench -e POSTGRES_PASSWORD=t -p 5432:5432 postgres:17
POSTGRES_URL=postgres://postgres:t@127.0.0.1:5432/postgres node bench/postgres/rank.mjs es
POSTGRES_URL=postgres://postgres:t@127.0.0.1:5432/postgres node bench/postgres/speed.mjs es
```

The FTS5 database goes to `bench/postgres/work/`, which git ignores.

## Results

Spanish, on 2026-12-19: 249,591 passages, 648 dev questions, PostgreSQL 17.12 in Docker, `node:sqlite` in Node 24, on one machine. Full output in `results/`.

dev nDCG@10, any word, stop words left out:

| Ranking | nDCG@10 | Recall@100 | Against FTS5 |
|---|---|---|---|
| FTS5 `bm25`, the `rank()` default | 0.576 | 0.927 | |
| `ts_rank`, stems 4, normalization 0: the `rank()` default | 0.453 | 0.684 | -0.122 [-0.147, -0.098] |
| `ts_rank`, stems 1, normalization 0 | 0.439 | 0.689 | -0.137 |
| `ts_rank`, stems 4, normalization 16 | 0.228 | 0.625 | -0.347 |
| `ts_rank`, stems 4, normalization 1 | 0.205 | 0.612 | -0.370 |
| `ts_rank_cd`, stems 4, normalization 0 | 0.335 | 0.709 | -0.241 |
| `ts_rank`, stems 4, normalization 2 or 8 | 0.020 to 0.028 | 0.218 to 0.270 | about -0.55 |

Every difference against FTS5 has p < 0.001.

German and French, run the same way on 2026-12-20, agree: the `rank()` default ranks best of the 13 PostgreSQL settings, and below FTS5 (p < 0.001).

| | Passages | Questions | FTS5 `bm25` | `ts_rank`, the `rank()` default | Difference | Recall@100, FTS5 | Recall@100, PostgreSQL |
|---|---|---|---|---|---|---|---|
| Spanish | 249,591 | 648 | 0.576 | 0.453 | -0.122 [-0.147, -0.098] | 0.927 | 0.684 |
| German | 250,518 | 305 | 0.420 | 0.335 | -0.084 [-0.117, -0.051] | 0.804 | 0.640 |
| French | 250,125 | 343 | 0.376 | 0.319 | -0.057 [-0.091, -0.025] | 0.900 | 0.703 |

**Why PostgreSQL ranks worse.** `ts_rank` counts how often and where the query's words occur in a row, but not how rare each word is across the table: a common word weighs as much as a rare one. FTS5's `bm25` weighs each word by its rarity, and saturates how much repeats count. Adding rarity to `ts_rank` (below) closed about a quarter of the gap. Every normalization that takes the row's length into account scored lower than none.

**What else was tried**, on the same questions:
- weighing each word's `ts_rank` by its inverse document frequency, counted with one query per word: 0.486 at best (stems 8, normalization 0), at about 940 ms a question with every variant computed;
- `bm25` computed in SQL from the `tsvector`: tens of seconds a question, too slow to finish.

Neither is in the package. A PostgreSQL extension that ranks by `bm25` might do better; that hasn't been measured.

Time for the 10 best rows by `rank()`, 648 dev questions, stop words left out:

| Mode | FTS5 median | p90 | p99 | PostgreSQL median | p90 | p99 |
|---|---|---|---|---|---|---|
| all words | 1.9 ms | 5.0 | 11.8 | 1.0 ms | 1.9 | 4.7 |
| any word | 20.4 ms | 50.8 | 95.9 | 107.4 ms | 365.2 | 508.1 |

In `any` mode a question matches many rows, and PostgreSQL reads each one's `tsvector` from the table to compute `ts_rank`, where FTS5 ranks from its index.

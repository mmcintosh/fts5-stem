# MySQL benchmark

Measures how `defineMysqlTable()` ranks and how fast it is, against the FTS5 search table, on the same [MIRACL](https://github.com/project-miracl/miracl) questions and passages as [bench/postgres](../postgres). Both engines find the same rows for a query (the fuzz test in `test/mysql.test.ts` checks that), so the ranking comparison is only about order.

## What it runs

`rank.mjs LANG` builds on `bench/postgres/rank.mjs`, which must run first: it takes the same passages (every passage judged for a dev question, and others chosen by a hash of their id, up to `PASSAGES`, default 250,000), FTS5's scores from `bench/postgres/results/LANG.json`, and its FTS5 database for the timings.

- It loads the passages into a MySQL table, with the title written 3 times (`weights: { title: 3 }`), then searches each dev question that has a relevant passage, in `any` mode with the language's stop words left out. It reports nDCG@10 and Recall@100, and the difference against FTS5 with a 95% bootstrap interval and a paired randomization test.
- It times the 10 best rows for every dev question, in `all` and `any` mode, in both engines. Each question runs once to warm the caches, then once measured. MySQL's times include the round trip to the server, on the same machine.

`REUSE=1` ranks on the table a run before loaded.

## Running it

```sh
pnpm build
bench/miracl/fetch.sh es 10
# bench/postgres/rank.mjs es first: see bench/postgres/README.md
docker run -d --name my-bench -e MYSQL_ROOT_PASSWORD=t -e MYSQL_DATABASE=t -p 3306:3306 mysql:8.4 --innodb-buffer-pool-size=1G
MYSQL_URL=mysql://root:t@127.0.0.1:3306/t node bench/mysql/rank.mjs es
```

## Results

Spanish, on 2026-12-19: 249,591 passages, 648 dev questions, MySQL 8.4.13 in Docker with a 1 GB buffer pool, `node:sqlite` in Node 24, on one machine. Full output in `results/`.

dev nDCG@10, any word, stop words left out:

| Ranking | nDCG@10 | Recall@100 | Against FTS5 |
|---|---|---|---|
| FTS5 `bm25`, the `rank()` default | 0.576 | 0.927 | |
| InnoDB relevance, title written 3 times | 0.437 | 0.875 | -0.138 [-0.162, -0.115], p < 0.001 |
| InnoDB relevance, title written once (0.392 in the weights below: ties broken differently) | 0.393 | 0.881 | -0.183 [-0.206, -0.159], p < 0.001 |

**Why MySQL ranks worse.** InnoDB's relevance multiplies how often a word occurs in a row by the square of its inverse document frequency. It has no column weights, doesn't account for the row's length, and doesn't saturate repeated words, as FTS5's `bm25` does. Writing a column more than once is the one way to weigh it.

**Weights tried**, nDCG@10 with each part of the text written this many times (title words, title stems, body words, body stems), loaded from the same rows:

| Written | nDCG@10 | Median, any word | Indexed text |
|---|---|---|---|
| 1, 1, 1, 1 | 0.392 | 128 ms | 298 MB |
| 3, 3, 1, 1 (`weights: { title: 3 }`) | 0.437 | 139 ms | 329 MB |
| 5, 5, 1, 1 | 0.438 | 138 ms | 361 MB |
| 10, 10, 1, 1 | 0.419 | 142 ms | 439 MB |
| 10, 5, 2, 1 | 0.432 | 169 ms | 527 MB |
| 5, 20, 1, 4 | 0.430 | 663 ms | 945 MB |
| 1, 4, 1, 4 | 0.382 | 170 ms | 782 MB |

Writing stems more than once, as FTS5's default weights would suggest, didn't help, and made the text and the queries much slower. The package writes a column's words and stems the same number of times.

Time for the 10 best rows by `rank()`, 648 dev questions, stop words left out:

| Mode | FTS5 median | p90 | p99 | MySQL median | p90 | p99 |
|---|---|---|---|---|---|---|
| all words | 1.8 ms | 4.6 | 9.9 | 23.4 ms | 60.1 | 140.8 |
| any word | 17.7 ms | 43.6 | 78.2 | 114.8 ms | 294.4 | 554.7 |

# D1 speed test

This test measures how fast the package's searches run on Cloudflare D1 at a realistic size: one language's MIRACL corpus (about a million Wikipedia passages for Spanish) in one D1 database, searched with real questions through a Worker, as an application would. Search quality is measured separately, in [bench/miracl](../miracl); D1 runs the same SQLite FTS5, so its quality scores would be the same.

## What it measures

`run.mjs` sends each MIRACL dev question to the Worker, one at a time:
- requiring all words, and requiring any word, each with and without stop words;
- typed one character at a time, as a search box sends it while you type: the first 50 questions, up to 30 characters each, with stop words left out and the last word as a prefix (`prefix: true`, from 3 characters).

The Worker builds each query with `match()`, ranks it with `rank()` (title weighted 2) and takes the top 10. It returns two figures from D1:
- the time D1 spent on the SQL (`meta.duration`);
- the rows the query read (`meta.rows_read`), which is what D1 bills.

The results give the median, 90th percentile, 99th percentile and maximum of each. They also give the round trip from the machine running `run.mjs`, which adds the network and the Worker.

## Running it

On a Workers Paid plan the test fits within the included usage:
- **Writes:** a million passages are about a million rows written. FTS5's own index writes are not counted separately.
- **Reads:** each question reads at most the rows it matches.
- **Storage:** the database is a few GB, and 5 GB is included. Delete it after the test.

```sh
pnpm build                                             # from the top of the repo
bench/miracl/fetch.sh es 10                            # the corpus, as for the quality benchmark
node bench/d1-speed/export.mjs bench/miracl/work/data/es bench/d1-speed/sql    # SQL files, indexed by this package
cd bench/d1-speed
npx wrangler d1 create fts5-snowball-speed             # put its id in wrangler.jsonc
for f in sql/*.sql; do npx wrangler d1 execute fts5-snowball-speed --remote --file "$f"; done
openssl rand -hex 32 > .admin-token
npx wrangler secret put ADMIN_TOKEN < .admin-token
npx wrangler deploy
node run.mjs https://fts5-snowball-speed.<your-subdomain>.workers.dev ../miracl/work/data/es
npx wrangler delete && npx wrangler d1 delete fts5-snowball-speed     # afterwards
```

For typo correction, with [bench/typos](../typos)' results in place, fill the word list and run `correct.mjs` before deleting the database:

```sh
curl -X POST -H "Authorization: Bearer $(cat .admin-token)" https://fts5-snowball-speed.<your-subdomain>.workers.dev/api/words
node correct.mjs https://fts5-snowball-speed.<your-subdomain>.workers.dev ../miracl/work/data/es
node refresh.mjs https://fts5-snowball-speed.<your-subdomain>.workers.dev
```

Git ignores `.admin-token`, `.dev.vars`, `.wrangler/` and `sql/`. The results go to `results/LANG.json` (every query) and `results/LANG.txt` (the summary).

## Results

Spanish, 2026-12-06: 1,061,397 passages, a database of 1.8 GB in D1's ENAM region, the 648 MIRACL dev questions. D1 ms is D1's own time for the SQL; rows read is what D1 bills. `results/es.txt` has the summary, and `results/es.json` every query.

| Mode | Questions with results | D1 ms: median | p90 | p99 | Rows read: median | p99 |
|---|---|---|---|---|---|---|
| All words | 223 of 648 | 53 | 347 | 576 | 1 | 152 |
| All words, stop words left out | 370 of 648 | 6.9 | 16 | 32 | 2 | 680 |
| Any word | 644 of 644 | 1,810 | 2,885 | 3,911 | 1,933,392 | 2,066,078 |
| Any word, stop words left out | 648 of 648 | 74 | 145 | 272 | 101,268 | 440,040 |

Typed one keystroke at a time (1,422 searches, stop words left out, `prefix: true`):

| Last word | Searches | D1 ms: median | p90 | p99 | max | Rows read: median |
|---|---|---|---|---|---|---|
| 1 to 2 characters (a whole word) | 501 | 15 | 103 | 521 | 863 | 1,852 |
| 3 characters (a prefix) | 184 | 45 | 295 | 779 | 1,003 | 4,844 |
| 4 characters | 147 | 52 | 539 | 628 | 922 | 39,628 |
| 5 or more | 355 | 35 | 88 | 289 | 380 | 14,090 |

What it shows:
- **"Any word" with every word is too heavy for D1 at this size.** Each question read about 1.9 million rows and took 1.8 s of D1's time. 443 of the 648 questions needed more than one try, and the 4 that failed all three were refused as overloaded ("Too many resources consumed within a 10 second window"), though the questions were sent one at a time. The other modes needed a second try for 3% of their searches or fewer.
- **Leaving stop words out makes it 24 times faster** and reads 19 times fewer rows. On MIRACL it cost no quality in Spanish (-0.001 nDCG@10) or French (+0.006), but lowered Hindi by 0.019 and Arabic by 0.014 ([bench/miracl](../miracl)).
- **"All words" is fast but finds little for a whole question**: a third of the questions found anything, and 45 a full page of 10. Search box queries are usually shorter than these questions.
- **Search as you type stays interactive**: half the keystrokes took under 31 ms of D1's time, 99% under 630 ms. A 3-character prefix is the slowest; from 5 characters it's quicker again.
- **The round trip** from the machine running the test added about 80 ms to D1's time: a median of 86 ms for "all words, stop words left out" and 155 ms for "any word, stop words left out".

**All words, then any word**. `MODES=strategy node run.mjs …` runs all words first, with stop words left out, and any word when that finds fewer than 10 (`results/es-strategy.*`):

| | Questions | D1 ms: median | p90 | p99 | Rows read: median |
|---|---|---|---|---|---|
| Both together | 648 | 68 | 152 | 252 | 77,702 |
| All words found 10 or more | 127 | 8.9 | 23 | 36 | 66 |
| Widened to any word | 521 | 84 | 169 | 259 | 106,383 |

Against any word alone with stop words left out (74 ms, 101,268 rows), that saves little, because all words rarely fills a page for a whole question. It doesn't help quality either ([bench/miracl](../miracl)).

**Typo correction.** On 2026-12-16, on the same database, `correct()` ran on 300 of the questions, one at a time, with stop words left out (`results/es-correct.*`). The word list has the 285,866 words found in at least 3 passages (`minRows: 3`).

| | D1 ms: median | p90 | p99 | max | Rows read: median | p99 | Queries: median |
|---|---|---|---|---|---|---|---|
| Question, spelled right | 2.6 | 4.3 | 31 | 62 | 36 | 269 | 1 |
| Question, with one typo | 20 | 45 | 61 | 97 | 217 | 433 | 3 |
| The misspelled word alone | 17 | 44 | 60 | 65 | 199 | 207 | 3 |

- **The suggestions** were the same as `node:sqlite`'s for all 300 typos, and no request failed. Two of the 900 had slow round trips (29 s and 8 s), though D1 reported at most 97 ms for any of them.

**Refreshing the word list.** `refresh.mjs` runs `refresh()` while it sends searches one after another, and for 10 seconds more (`results/es-refresh.txt`, 2026-12-16):

| | Time | D1 ms per query: median | max | Rows read | Rows written | Searches: failed | round trip: median | p99 |
|---|---|---|---|---|---|---|---|---|
| No refresh running | | | | | | 0 of 59 | 118 ms | 391 ms |
| From nothing | 28 s | 22 | 327 | 2.9 million | 857,598 | 0 of 202 | 124 ms | 367 ms |
| Nothing changed, three runs | 18 to 44 s | 22 to 27 | 222 to 319 | 4.3 million | 0 | 0 of 488 | 110 to 213 ms | 458 to 622 ms |

It reads the index's vocabulary 25,000 entries at a time, 83 steps here, and rests after each step for as long as the step took. Both matter:
- **In one transaction**, as `refresh()` first worked, it took 7 s. D1 runs one query at a time, so searches waited and then failed, and one of three runs failed as overloaded ("Too many resources consumed within a 10 second window").
- **In steps without rests**, searches got through, but all four runs failed as overloaded.
- **Resting half as long, or twice as long**, also worked, with no failures in three runs.

Each step is two queries from the Worker, as D1 counts a batch as one: 166 here, of the 1,000 that the Workers Paid plan allows per request. The Free plan allows 50, enough for about 600,000 entries (an entry is a word or stem in one column): about 100,000 passages like these in Spanish or English, or 50,000 in Finnish.

**Cost.** Importing the passages wrote about 1.06 million rows (12 files, about 15 minutes; one file hit a transient D1 error and was imported again). The first run read 1.37 billion rows, 1.17 billion of them in "any word" with every word: 5.5% of the 25 billion rows a Workers Paid plan includes each month, or $1.37 beyond it.

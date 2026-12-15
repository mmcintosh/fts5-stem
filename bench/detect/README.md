# Choosing the query's language

When one table holds rows in several languages, a query has to be stemmed in some language. This test compares the ways to choose it, on [MIRACL](https://github.com/project-miracl/miracl) questions, with the package's own `match()`, `rank()` and `pickLanguages()`.

**The table.** One FTS5 table with 1,049,666 Wikipedia passages in English, Spanish, French, German and Finnish, about 200,000 each, every row stemmed in its own language: every passage judged for a dev question, and a sample of the others.

**The queries.** 1,554 dev questions, about 300 per language. Each is also cut down to its two longest words, in lower case, to stand in for a short search. Those are made from questions, not typed by people, and are scored with the question's judgments, so read them as a comparison between strategies, not as scores for real short searches.

**The detector.** [ELD](https://github.com/nitotm/efficient-language-detector-js) 2.1.1 with its medium database.

Every query runs with `mode: 'any'`, the title weighted 5 and the default stem weight. Scores are nDCG@10; comparisons use a two-sided paired randomization test (20,000 sign flips).

## Results

2026-12-15. `results/report.txt` has the whole output, and `results/LANG.json` every query.

| Languages searched | Questions | Two words |
|---|---|---|
| The query's own, known | 0.513 | 0.299 |
| `pickLanguages()`, default margin (0.1) | 0.513 | 0.273 |
| The detector's best, always (margin 0) | 0.511 | 0.271 |
| Every language | 0.491 | 0.269 |
| None (exact words only) | 0.453 | 0.238 |

- **Questions**: `pickLanguages()` is 0.022 better than searching every language (p < 0.001), and within 0.001 of knowing the language. It chose one language for 95.5% of them, and was right each time.
- **Two words**: it is no better than searching every language (+0.005, p 0.14). Knowing the language is worth 0.026 more (p < 0.001). ELD's best guess was wrong for 8% of these.
- **The margin**: from 0.05 to 0.15 the scores stay within 0.003. At 0.2 and 0.3, questions lose 0.006 and 0.015, as more of them are searched in every language.
- **Rows**: over 5,000 of the passages, `pickLanguages()` chose one language for 98.2%, and was right for 99.7% of those (`results/passages.txt`).

## Running it

From the repository root. The data is the same as for [bench/miracl](../miracl), and the table takes 1.7 GB.

```sh
pnpm build
bench/miracl/fetch.sh en 32; bench/miracl/fetch.sh es 10; bench/miracl/fetch.sh fr 15; bench/miracl/fetch.sh de 15; bench/miracl/fetch.sh fi
node bench/detect/mixed.mjs build
for l in en es fr de fi; do node bench/detect/mixed.mjs run $l; done
node bench/detect/mixed.mjs passages
node bench/detect/mixed.mjs report
```

# Typos

What `defineWordList()` and its `correct()` do for misspelled searches, and to correctly spelled ones, on [MIRACL](https://github.com/project-miracl/miracl) questions in eight languages: Arabic, English, Finnish, French, German, Indonesian, Persian and Spanish.

**The tables.** The indexes of [bench/miracl](../miracl), of 1 to 2.2 million Wikipedia passages each, with a word list of the words found in at least 3 passages (`minRows: 3`).

**The queries.** About 300 dev questions per language, 2,396 in all. Each is also cut down to its two longest words, in lower case, to stand in for a short search. One word of each query, of 4 letters or more and not a stop word, is misspelled.

**The typos.** The single edits in Wikipedia's lists of misspellings in English and Spanish, made again in other words where the same letters occur: for example, if a list has "recieve", another word's "ei" may be swapped. Arabic and Persian get the same kinds of edit in the same shares, anywhere in the word, with letters from the questions. So every query has exactly one edit. Real ones can have more, and mix in other mistakes.

Queries run with the language's stop words left out, the title weighted 5 and the default stem weight. Scores are nDCG@10; comparisons use a two-sided paired randomization test (20,000 sign flips).

## Results

2026-12-16. `results/report.txt` has every language.

| | Spelled right | With a typo | Corrected |
|---|---|---|---|
| Questions, any word | 0.407 | 0.258 | 0.357 |
| Two words, any word | 0.195 | 0.039 | 0.164 |
| Two words, all words | 0.184 | 0.009 | 0.150 |
| Two words, all words: found nothing | 5.4% | 86.3% | 12.8% |

- **Every language gains** (p < 0.001 in each). On questions, correcting wins back 70 to 83% of what the typo cost in English, French, German, Indonesian and Spanish, 65% in Finnish, 41% in Persian and 35% in Arabic.
- **The misspelled word** was put right in 68% of the queries, changed to another word in 7% and left alone in 25%. It's left alone when the table has the typo too often, when the typo is another real word, or when its stem is one the table has.
- **Correctly spelled queries**: `correct()` changed 1.2% of the questions, with no measurable effect on their scores (p 0.61). Persian's change most often, at 6.7%.
- **Time**: a median 15 ms per query in `node:sqlite`, from 5 ms in Arabic to 83 ms in Finnish. Long words take longest. [bench/d1-speed](../d1-speed) has the times on Cloudflare D1.

**Real misspellings**, from the same Wikipedia lists, whose right word the table has:

| Passages | English: right | another word | none | Spanish: right | another word | none |
|---|---|---|---|---|---|---|
| 10,000 | 76% | 9% | 15% | 80% | 8% | 12% |
| 100,000 | 74% | 9% | 18% | 71% | 10% | 20% |
| About a million | 68% | 9% | 22% | 62% | 9% | 29% |

The larger the table, the more typos it has of its own.

**Small tables**, with every word in the list. "Suggested" is how many of the questions' correctly spelled words got a suggestion, most of them because the table doesn't have the word:

| | Passages | Words | List, beside the table | Filled in | Suggested | Median time |
|---|---|---|---|---|---|---|
| Arabic | 10,000 | 89,374 | 7.2 MB, 20.4 MB | 0.9 s | 6.1% | 2 ms |
| Arabic | 100,000 | 376,398 | 31.1 MB, 198.3 MB | 5.3 s | 2.1% | 4 ms |
| English | 10,000 | 53,675 | 3.9 MB, 18 MB | 0.7 s | 4.7% | 3 ms |
| English | 100,000 | 215,008 | 16.1 MB, 175.1 MB | 4.5 s | 1.1% | 10 ms |
| Finnish | 10,000 | 107,917 | 9.5 MB, 15 MB | 1.5 s | 8.3% | 7 ms |
| Finnish | 100,000 | 527,683 | 48.5 MB, 144.9 MB | 9.1 s | 2.4% | 29 ms |
| French | 10,000 | 53,798 | 4 MB, 15.3 MB | 0.6 s | 2.2% | 4 ms |
| French | 100,000 | 215,404 | 16.3 MB, 149.8 MB | 4.3 s | 0.4% | 13 ms |
| German | 10,000 | 88,044 | 7.7 MB, 18.4 MB | 1.0 s | 3.5% | 6 ms |
| German | 100,000 | 419,582 | 37.7 MB, 176.2 MB | 6.5 s | 1.7% | 28 ms |
| Indonesian | 10,000 | 48,416 | 3.6 MB, 14.4 MB | 0.6 s | 8.1% | 4 ms |
| Indonesian | 100,000 | 199,149 | 15 MB, 139.5 MB | 3.6 s | 2.5% | 10 ms |
| Persian | 10,000 | 42,938 | 3.3 MB, 17.9 MB | 0.5 s | 8.8% | 1 ms |
| Persian | 100,000 | 179,211 | 14.3 MB, 171.7 MB | 2.8 s | 4.4% | 4 ms |
| Spanish | 10,000 | 61,230 | 4.6 MB, 17.6 MB | 0.9 s | 2.6% | 5 ms |
| Spanish | 100,000 | 240,017 | 18.5 MB, 174.3 MB | 4.4 s | 0.6% | 16 ms |

`refresh()` rests after each step for as long as the step took, so about half of these times is rest.

## The rule

`correct()` replaces a word found in no row, and a word found in fewer than 10 rows if the suggestion is in at least 100 times as many. Other limits, on the same queries:

| Fewer rows than | Times as many | Questions: corrected | Spelled right, then corrected | Two words, all: found nothing | Correct questions changed |
|---|---|---|---|---|---|
| 1 | any | 0.347 | 0.408 | 21.0% | 0.8% |
| 3 | 100 | 0.352 | 0.407 | 15.5% | 1.0% |
| 10 | 30 | 0.358 | 0.407 | 12.5% | 1.5% |
| **10** | **100** | **0.357** | **0.407** | **12.8%** | **1.2%** |
| 10 | 300 | 0.355 | 0.408 | 13.7% | 1.2% |
| 50 | 100 | 0.359 | 0.407 | 10.8% | 1.8% |

They were chosen on these queries, so expect slightly less on others. The limits are constants in `src/words.ts`, not options; edit them to repeat this.

## Running it

From the repository root, with the [bench/miracl](../miracl) indexes built for the languages you want. Each gets a word list, of 13 MB in English to 64 MB in Finnish.

```sh
pnpm build
mkdir -p bench/miracl/work/typos
curl -sfL 'https://en.wikipedia.org/w/index.php?title=Wikipedia:Lists_of_common_misspellings/For_machines&action=raw' -o bench/miracl/work/typos/en.txt
curl -sfL 'https://es.wikipedia.org/w/index.php?title=Wikipedia:Corrector_ortogr%C3%A1fico/Listado&action=raw' -o bench/miracl/work/typos/es.txt
for l in ar de en es fa fi fr id; do node bench/typos/typos.mjs search $l; node bench/typos/typos.mjs small $l; done
for l in en es; do node bench/typos/typos.mjs words $l; done
node bench/typos/typos.mjs report
```

Wikipedia's lists (CC BY-SA 4.0) change over time, and nothing from them is stored here.

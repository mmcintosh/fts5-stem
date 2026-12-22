# Search on Cloudflare D1

A Worker that searches Wikipedia passages in Spanish, French and Hindi, stored in D1. It uses the package as an application would:
- one entry point per language;
- `defineSearchTable` for the table, inserts, `match`, `matchSql` and `orderBySql`;
- `highlighter()` to mark the words that matched, in the title and a snippet of the body;
- the stop word lists, for faster questions;
- `defineWordList()` to correct typos, with a link to search as typed;
- a fingerprint, so the page can say whether the index is current.

It also runs the package's runtime checks against real D1, which the Miniflare test in CI can't do.

## What's in it

| File | What it does |
|---|---|
| `src/worker.js` | The search page, the search API, and the admin endpoints: loading passages, filling the word list, running the checks and rebuilding the stems |
| `src/page.js` | The search page. Results go into the page as text, never as HTML |
| `load.mjs` | Loads passages and sample questions from MIRACL data |
| `check.mjs` | Runs the checks on the deployed Worker and compares its analyzer output with Node's |
| `wrangler.jsonc` | The Worker and its D1 database |

**API:**
- `GET /api/search?q=…&lang=es|fr|hi|all&mode=all|any&stop=1|0&prefix=1|0&fix=1|0`: the top 10 passages, with the language's stop words left out unless `stop=0`, and the last word read as a prefix with `prefix=1` (the page sends it while you type). Typos are corrected unless `fix=0`: `typed` is the query as sent, `q` the one searched for, and `correcting` what the correction cost. It returns highlighted pieces, the MATCH expression used, and D1's time and rows read. The query reads phrases, exclusions and OR (see the package README).
- `GET /api/status`: passages per language, words in the word list, and whether the index is current.
- `POST /api/load`, `POST /api/words`, `POST /api/check` and `POST /api/rebuild`: admin only. `/api/words` fills the word list again, which `load.mjs` does after loading. They need `Authorization: Bearer <ADMIN_TOKEN>`, and are off when no token is set. `/api/rebuild` recomputes every passage's stems in place with `rebuildStems()`, for when `/api/status` reports `stems` after an analyzer upgrade.

## Running it

From the repository root, build the package first, since the Worker bundles `dist/`:

```sh
pnpm install && pnpm build
cd examples/d1-demo
```

**Locally:**

```sh
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))" > .admin-token
printf 'ADMIN_TOKEN=%s\n' "$(cat .admin-token)" > .dev.vars
npx wrangler dev
```

**On Cloudflare:**

```sh
npx wrangler d1 create fts5-snowball-stage      # put its id in wrangler.jsonc
npx wrangler secret put ADMIN_TOKEN < .admin-token
npx wrangler deploy
```

**Then, against either one:**

```sh
node check.mjs URL                              # the runtime checks on that D1
node load.mjs URL DATA [PER_LANGUAGE]           # DATA: MIRACL data, as bench/miracl/fetch.sh leaves it
curl -X POST -H "Authorization: Bearer $(cat .admin-token)" URL/api/rebuild   # after an analyzer upgrade
```

`.admin-token`, `.dev.vars` and `.wrangler/` are ignored by git.

## Typos

The word list of the 9,000 passages has 79,966 words. On 2026-12-16, `refresh()` took 2 to 12 seconds: D1 worked for roughly 45 ms in each of its 7 steps, and the rest was sending the words and resting between steps. Correcting one word took 3 to 24 ms of D1's time and read about 200 rows. [bench/d1-speed](../../bench/d1-speed) has the figures for a million passages.

## The data

The passages are from Wikipedia (CC BY-SA 4.0), through the MIRACL dataset (Apache 2.0). The page credits them.

For each language, `load.mjs` takes:
- the passages judged relevant to its first 100 MIRACL dev questions, so the sample questions on the page have answers;
- other passages, chosen by a hash of their id, up to 3,000 by default.

**First load, on 2026-12-05:** 9,000 passages, 21.6 MB in D1, loaded in about a minute.

**Searches on that load:**
- One word: 0.6 to 1.5 ms in D1, reading 24 to 56 rows.
- Whole questions in "any word" mode, with and without stop words (`stop=1`, the default, and `stop=0`):

| Question | Without stop words | With stop words |
|---|---|---|
| ¿Cuál es el origen del rap? | 26.5 ms, 5,300 rows | 2.4 ms, 170 rows |
| Quelle est la capitale de la France ? | 26.5 ms, 11,364 rows | 3.0 ms, 3,538 rows |
| भारत की राजधानी क्या है? | 19.9 ms, 5,636 rows | 1.9 ms, 1,228 rows |

Words such as "el", "de" and "की" match almost every passage, so leaving them out cuts the work 8 to 11 times on this load. Their effect on quality is measured on MIRACL.

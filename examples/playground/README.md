# A playground: a box of postcards

A web page that searches 140 postcards in 61 languages, and shows why each one matched: the words it found, and the stem they share with the words of the search. SQLite's official WebAssembly build and fts5-stem both run in the browser, so there is no server code or database, and what a visitor types isn't sent anywhere. The page itself can be read in 12 languages, and starts in the browser's own if it's one of them.

It uses the package as an application would:
- `defineSearchTable` for the table, inserts, `match`, `matchSql` and `orderBySql`;
- `highlighter()` to mark the words that matched;
- `defineWordList()` to correct typos, with a button to search as typed;
- `createAnalyzer()` to show the stems of any text in any of the languages.

For comparison, each search of plain words also says how many cards SQLite finds on its own, with its default tokenizer and with its English stemmer.

## What's in it

| File | What it does |
|---|---|
| `src/app.js` | The page: fills the table, searches it, and shows the results as text, never as HTML |
| `src/postcards.js` | The cards: short texts written for this example, each with what it says in English |
| `src/ui.js` | The page's own words, in each of its 12 languages |
| `src/translations/` | What each card says, in each of those languages but English |
| `src/photos/`, `PHOTOS.md` | A picture for each card, and where each came from |
| `build.mjs` | Builds the page into `dist/` |
| `check.mjs` | Opens the built page in headless Chrome and tries it. CI runs it |
| `wrangler.jsonc` | A Cloudflare Worker that serves the files, with no code of its own |

## Running it

From the repository root, build the package first, since the page bundles it:

```sh
pnpm install && pnpm build
cd examples/playground
node build.mjs
node check.mjs --serve
```

Then open http://127.0.0.1:8797. `node check.mjs` on its own runs the checks, and needs Chrome installed.

`dist/` is plain files, so any static host will do. For your own Cloudflare account, change the address in `wrangler.jsonc` and run `npx wrangler deploy`. `src/_headers` sets a content security policy there; other hosts need it set their own way.

## Adding a card or a language

Add it to `src/postcards.js`. Its picture is a 600 by 400 WebP file in `src/photos/`, with a row in `PHOTOS.md` and the same source and its terms in the file's XMP metadata; `check.mjs` checks all of these.

To make the page readable in another language, add its text to `src/ui.js` and the cards' translations to `src/translations/`; it then appears in the page's language menu.

Corrections to the cards and the page's text from people who speak the languages are very welcome.

## Licence

The code and the cards' texts are under the repository's [MIT licence](../../LICENSE). The pictures are not: see [PHOTOS.md](PHOTOS.md).

# Contributing

Bug reports, fixes, new languages and measurements are all welcome. For anything bigger than a small fix, open an issue first, so we can agree on the approach before you spend time on it.

## Setting up

You need Node 22 or later and pnpm (the version in `package.json`'s `packageManager`; `corepack enable` sets it up).

```sh
pnpm install
pnpm build
pnpm test
```

## Before opening a pull request

CI runs all of these; running them first saves a round trip:

```sh
pnpm gen:check        # generated files match tools/languages.mjs
pnpm typecheck
pnpm lint
pnpm build
pnpm vectors:check    # vectors/vectors.json matches the build
REQUIRE_DIST=1 pnpm test
pnpm types:check      # the published types, under TypeScript 5 and the current release
pnpm pack:check       # the package as npm sees it
```

The PostgreSQL tests run on PGlite (PostgreSQL in WebAssembly) unless `POSTGRES_URL` names a server. The MySQL tests need a server, and are skipped without one. To run both against servers, as CI does:

```sh
docker run -d --name pg-test -e POSTGRES_PASSWORD=test -p 5432:5432 postgres:19
POSTGRES_URL=postgres://postgres:test@localhost:5432/postgres pnpm vitest run test/postgres.test.ts

docker run -d --name mysql-test -e MYSQL_ROOT_PASSWORD=test -e MYSQL_DATABASE=test -p 3306:3306 mysql:8.4
MYSQL_URL=mysql://root:test@127.0.0.1:3306/test pnpm vitest run test/mysql.test.ts
```

## What a change needs

- **Tests** for what it changes, in `test/`.
- **A CHANGELOG entry** under "Unreleased", for anything a user would notice.
- **The README**, where it describes what changed.
- **No change to stems by accident.** The stems are stored in people's tables, so a change to what the analyzer gives for any input means rebuilding existing indexes ([docs/migrations.md](docs/migrations.md)). The golden test (`test/golden.test.ts`) catches it. If the change is meant, raise the `version` of each language it changes in `tools/languages.mjs`, so only those languages' rows are rebuilt, run `pnpm gen`, and bump `ANALYZER_VERSION` in `src/analyzer.ts` (or, for a change to PostgreSQL's tsvector or MySQL's search text only, `VECTOR_FORM` or `TEXT_FORM`), record the new hashes with `UPDATE_GOLDEN=1 pnpm vitest run test/golden.test.ts`, and say at the top of the CHANGELOG entry that indexes need rebuilding.
- **Numbers, measured.** A claim about ranking or speed added to the README comes from a benchmark in `bench/`, with how to rerun it.

## Adding a language

Languages are listed in [tools/languages.mjs](tools/languages.mjs); `pnpm gen` writes each language's entry point and the package's exports from it.

- **With a Snowball stemmer:** add it to the list with the Snowball algorithm's name. [tools/vendor-snowball.sh](tools/vendor-snowball.sh) (`pnpm vendor`, which needs git, make and a C compiler) generates the stemmers from pinned upstream source, and refuses unless each matches upstream's own test vocabulary word for word.
- **With a stemmer from elsewhere:** it goes in `src/ported/`, and [tools/vendor-ported.mjs](tools/vendor-ported.mjs) (`pnpm ported`) must check it against the upstream code it came from, run as it is. Its licence must allow it, and its notice goes in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Through a related language's stemmer:** add the code to that language's `aliases`, as Croatian and Bosnian are for Serbian, with a measurement in [bench/stemmers](bench/stemmers) showing the stemmer suits it. Its stems share the other language's tag.
- **With no stemmer yet:** add it with `exact: true`, and its words are searched as written. `pnpm build && node tools/exact-sample.mjs` writes the real words the tests run it on.
- **Stop words:** `pnpm stopwords` fetches each language's list from pinned upstream files; [tools/vendor-stopwords.mjs](tools/vendor-stopwords.mjs) says which.
- **Then** `pnpm build` and `pnpm vectors`, and the checks above. A measurement of the stemmer, as in [bench/stemmers](bench/stemmers), helps decide whether it earns its place.

## Pull requests and commits

- Keep a pull request to one change, and describe what it changes and how you checked it.
- A workflow checks commit messages and pull request text for some trailer lines, and the pull request fails if it finds one.
- By contributing, you agree that your contribution is licensed under the [MIT License](LICENSE), like the rest of the package.

#!/usr/bin/env bash
# Publishes the TypeScript source to JSR, from a folder holding only what jsr.json publishes, plus
# jsr.json and package.json. Deno then type-checks the package as its users get it: in this repo it
# would also apply tsconfig.json, whose stricter options the vendored Snowball code (`// @ts-check`
# upstream) was never written for.
#
# --sloppy-imports: the source imports without extensions, as the npm build expects. Deno resolves
# them and rewrites each to its file (`./analyzer` to `./analyzer.ts`) in what it uploads.
#
# Usage:
#   tools/jsr-publish.sh --dry-run   check it, and list the files, without publishing (CI)
#   tools/jsr-publish.sh             publish (the release workflow, with GitHub's OIDC token)
#
# Needs Deno and Node.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

cd "$root"
mapfile -t include < <(node -p "require('./jsr.json').publish.include.join('\n')")
cp -R "${include[@]}" jsr.json package.json "$stage/"

cd "$stage"
deno publish --sloppy-imports "$@"

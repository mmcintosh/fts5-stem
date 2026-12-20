#!/usr/bin/env bash
# Installs @mmcintosh/fts5-stem VERSION from JSR into the current folder, as a user would, with
# RUNTIME (deno or bun): the release's check of the version it just published, and CI's check of
# this script against a stand-in registry that makes every version look a minute old
# (test/runtimes/fresh-registry.mjs).
#
#   tools/jsr-install.sh RUNTIME VERSION
#
# Both runtimes can refuse a version younger than a set age: Deno by default (24 hours, from 2.9),
# Bun when configured. A release checks a version minutes old, so the age limit is set to 0 here.
# Deno reads JSR_URL for its registry. For Bun, this script's JSR_NPM_REGISTRY sets the registry
# it writes to .npmrc (default https://npm.jsr.io).
set -euo pipefail
runtime=$1
version=$2
case "$runtime" in
  deno)
    echo '{ "minimumDependencyAge": 0 }' > deno.json
    deno add "jsr:@mmcintosh/fts5-stem@$version"
    ;;
  bun)
    echo '{ "private": true, "type": "module" }' > package.json
    # As `bunx jsr add` sets it up. --no-cache: Bun otherwise keeps a registry answer for minutes.
    echo "@jsr:registry=${JSR_NPM_REGISTRY:-https://npm.jsr.io}" > .npmrc
    bun add --no-cache --minimum-release-age=0 "@mmcintosh/fts5-stem@npm:@jsr/mmcintosh__fts5-stem@$version"
    ;;
  *) echo "usage: $0 deno|bun VERSION" >&2; exit 2 ;;
esac

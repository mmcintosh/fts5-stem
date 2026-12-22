# Security

## Reporting a vulnerability

Please report it privately, through [GitHub's private vulnerability reporting](https://github.com/mmcintosh/fts5-stem/security/advisories/new) (the repository's Security tab, then "Report a vulnerability"), not in a public issue. Say what's affected, which version, and how to reproduce it.

You'll hear back in the advisory. A fix is released first, then the advisory is published, with credit to you if you'd like it.

## Supported versions

Fixes go into the next release. Before 1.0, only the latest release is supported.

## What's in scope

The package builds SQL and search queries from what people type, so the things that matter most are:

- SQL injection: user input reaching SQL other than as a bound parameter, through `match()`, `rank()`, `orderBySql()`, the PostgreSQL and MySQL helpers, migrations or the runners.
- Search syntax that lets a query read rows it shouldn't, or escape the table or columns it was built for.
- Input that makes the analyzer, tokenizer or query parser take far longer than its size suggests (a regular expression or loop blowing up).
- The release itself: a published version that doesn't match this repository's code. Each npm and JSR release carries provenance, which `npm audit signatures` and the package's JSR page show.

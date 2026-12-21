# Third-party notices

Paths below are the npm package's. The JSR package ships the TypeScript source instead, with the same files at `src/snowball/LICENSE.snowball`, `src/ported/LICENSE.apache` and `src/ported/NOTICE`.

## Snowball

The stemmers in `dist/` (generated into `src/snowball/` by `tools/vendor-snowball.sh`) are
generated from [Snowball](https://snowballstem.org) 3.2.1 and are covered by its BSD 3-Clause
licence, reproduced in full in `dist/LICENSE.snowball`:

> Copyright (c) 2001, Dr Martin Porter
> Copyright (c) 2004,2005, Richard Boulton
> Copyright (c) 2013, Yoshiki Shibukawa
> Copyright (c) 2006-2025, Olly Betts
> All rights reserved.

This package is not affiliated with or endorsed by the Snowball project.

## Stemmers ported from Apache Lucene, Orama and Wikimedia

The stemmers for Bengali, Bulgarian, Galician, Latvian and Telugu (`src/ported/`, bundled into
`dist/`) are ported to JavaScript from [Apache Lucene](https://lucene.apache.org) 10.6.1, and the one
for Albanian from Lucene's main branch at commit 3de32d448b6b7ee6e1c3b5efd2a80f93acc7361a. The
Slovenian stemmer is Orama's (`packages/stemmers/lib/sl.js` at commit
f350490a2f87b08391acadfbaf875d9a5e9e2505 of [orama](https://github.com/oramasearch/orama)), with
its export renamed. The Slovak stemmer is ported from Wikimedia's `SlovakStemmer`
(`opensearch-extra-analysis-slovak` at commit 0202434bfd1a3a7e2cf520f7ab2d9fdb67b4f032 of
[search-extra](https://github.com/wikimedia/search-extra)), which the Wikimedia Foundation licenses
under the Apache License, Version 2.0. They are covered by the Apache License, Version 2.0, reproduced in full in
`dist/LICENSE.apache`, and `dist/NOTICE` carries upstream's notices:

> Apache Lucene
> Copyright 2001-2025 The Apache Software Foundation
>
> This product includes software developed at
> The Apache Software Foundation (http://www.apache.org/).

> Copyright 2023 OramaSearch Inc.

Wikimedia's Slovak stemmer is based on Lucene's Light Stemmer for Czech, and its Slovak suffix
information is adapted from [stemm-sk](https://github.com/mrshu/stemm-sk), under the MIT License,
which `dist/NOTICE` reproduces in full:

> Copyright (c) 2015 Marek Šuppa

This package is not affiliated with or endorsed by the Apache Software Foundation, Orama or the
Wikimedia Foundation.

## Stop word lists

`dist/stopwords.*` (generated into `src/stopwords.ts` by `tools/vendor-stopwords.mjs`) holds:

- **Snowball's lists** for Danish, Dutch, English, Finnish, French, German, Hungarian, Indonesian,
  Irish, Italian, Norwegian, Portuguese, Russian, Sesotho, Spanish, Swedish and Ukrainian, from
  the [Snowball website](https://github.com/snowballstem/snowball-website). They are covered by the
  same BSD 3-Clause licence as the stemmers (`dist/LICENSE.snowball`), with the website's notice:

  > Copyright (c) 2001, Dr Martin Porter,
  > Copyright (c) 2002, Richard Boulton.
  > All rights reserved.

- **Jacques Savoy's lists** for Arabic, Persian and Hindi, as shipped by
  [Apache Lucene](https://github.com/apache/lucene) 10.6.0. Their files say: "This file was created
  by Jacques Savoy and is distributed under the BSD license."

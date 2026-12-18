# Third-party notices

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

## Stemmers ported from Apache Lucene and Orama

The stemmers for Albanian, Bengali, Bulgarian, Galician, Latvian and Telugu (`src/ported/`, bundled
into `dist/`) are ported to JavaScript from [Apache Lucene](https://lucene.apache.org) 10.6.1, and
for Albanian from Lucene's main branch at commit 3de32d448b6b7ee6e1c3b5efd2a80f93acc7361a. The
Slovenian stemmer is Orama's (`packages/stemmers/lib/sl.js` at commit
f350490a2f87b08391acadfbaf875d9a5e9e2505 of [orama](https://github.com/oramasearch/orama)), with
its export renamed. They are covered by the Apache License, Version 2.0, reproduced in full in
`dist/LICENSE.apache`, and `dist/NOTICE` carries upstream's notices:

> Apache Lucene
> Copyright 2001-2025 The Apache Software Foundation
>
> This product includes software developed at
> The Apache Software Foundation (http://www.apache.org/).

> Copyright 2023 OramaSearch Inc.

This package is not affiliated with or endorsed by the Apache Software Foundation or Orama.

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

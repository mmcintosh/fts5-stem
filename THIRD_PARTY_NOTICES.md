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

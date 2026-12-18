// Bulgarian: BulgarianAnalyzer's chain after its tokenizer, ported to JavaScript from Apache Lucene 10.6.1:
// LowerCaseFilter (CharacterUtils.toLowerCase), then bg/BulgarianStemFilter with bg/BulgarianStemmer and
// util/StemmerUtil. Stop words are left to this package. Strings are handled as UTF-16 code units, like Java's char[].
// Lucene is Copyright The Apache Software Foundation and licensed under the Apache License, Version 2.0
// (LICENSE.apache, NOTICE); this port is a derivative work under the same licence.
// The analyzer passes stem() one word, as src/normalize.ts finds and lowercases it; Lucene's own lowercasing,
// with Java 21's tables, runs again here. tools/vendor-ported.mjs checks the port against Lucene itself.

import { lowerCase } from './java-char.js';

// StemmerUtil.endsWith(char[] s, int len, String suffix)
function endsWith(s, len, suffix) {
  const n = suffix.length;
  if (n > len) return false;
  for (let i = n - 1; i >= 0; i--) if (s[len - (n - i)] !== suffix[i]) return false;
  return true;
}

// BulgarianStemmer.stem: s is the term as an array of UTF-16 code units (one-char strings),
// modified in place; returns the new length.
function bgStem(s, len) {
  if (len < 4) return len; // do not stem
  if (len > 5 && endsWith(s, len, 'ища')) return len - 3;
  len = removeArticle(s, len);
  len = removePlural(s, len);
  if (len > 3) {
    if (endsWith(s, len, 'я')) len--;
    if (endsWith(s, len, 'а') || endsWith(s, len, 'о') || endsWith(s, len, 'е')) len--;
  }
  // the rule to rewrite ен -> н is duplicated in the paper; fixed here as in the perl implementation
  if (len > 4 && endsWith(s, len, 'ен')) {
    s[len - 2] = 'н';
    len--;
  }
  if (len > 5 && s[len - 2] === 'ъ') {
    s[len - 2] = s[len - 1]; // replace ъN with N
    len--;
  }
  return len;
}

// Mainly remove the definite article.
function removeArticle(s, len) {
  if (len > 6 && endsWith(s, len, 'ият')) return len - 3;
  if (len > 5) {
    if (endsWith(s, len, 'ът') || endsWith(s, len, 'то') || endsWith(s, len, 'те')
      || endsWith(s, len, 'та') || endsWith(s, len, 'ия')) return len - 2;
  }
  if (len > 4 && endsWith(s, len, 'ят')) return len - 2;
  return len;
}

function removePlural(s, len) {
  if (len > 6) {
    if (endsWith(s, len, 'овци')) return len - 3; // replace with о
    if (endsWith(s, len, 'ове')) return len - 3;
    if (endsWith(s, len, 'еве')) {
      s[len - 3] = 'й';
      return len - 2;
    }
  }
  if (len > 5) {
    if (endsWith(s, len, 'ища')) return len - 3;
    if (endsWith(s, len, 'та')) return len - 2;
    if (endsWith(s, len, 'ци')) {
      s[len - 2] = 'к';
      return len - 1;
    }
    if (endsWith(s, len, 'зи')) {
      s[len - 2] = 'г';
      return len - 1;
    }
    if (s[len - 3] === 'е' && s[len - 1] === 'и') {
      s[len - 3] = 'я'; // replace е with я, remove и
      return len - 1;
    }
  }
  if (len > 4) {
    if (endsWith(s, len, 'си')) {
      s[len - 2] = 'х';
      return len - 1;
    }
    if (endsWith(s, len, 'и')) return len - 1;
  }
  return len;
}

export function stem(word) {
  const s = lowerCase(word).split(''); // split('') yields UTF-16 code units, like char[]
  return s.slice(0, bgStem(s, s.length)).join('');
}

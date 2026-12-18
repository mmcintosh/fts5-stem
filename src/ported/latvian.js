// Latvian: LatvianAnalyzer's chain after its tokenizer, ported to JavaScript from Apache Lucene 10.6.1:
// LowerCaseFilter (CharacterUtils.toLowerCase), then lv/LatvianStemFilter with lv/LatvianStemmer and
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

// LatvianStemmer.affixes, in order: [suffix, vowel count of the suffix, fires palatalization rules]
const AFFIXES = [
  ['ajiem', 3, false], ['ajai', 3, false],
  ['ajam', 2, false], ['ajām', 2, false],
  ['ajos', 2, false], ['ajās', 2, false],
  ['iem', 2, true], ['ajā', 2, false],
  ['ais', 2, false], ['ai', 2, false],
  ['ei', 2, false], ['ām', 1, false],
  ['am', 1, false], ['ēm', 1, false],
  ['īm', 1, false], ['im', 1, false],
  ['um', 1, false], ['us', 1, true],
  ['as', 1, false], ['ās', 1, false],
  ['es', 1, false], ['os', 1, true],
  ['ij', 1, false], ['īs', 1, false],
  ['ēs', 1, false], ['is', 1, false],
  ['ie', 1, false], ['u', 1, true],
  ['a', 1, true], ['i', 1, true],
  ['e', 1, false], ['ā', 1, false],
  ['ē', 1, false], ['ī', 1, false],
  ['ū', 1, false], ['o', 1, false],
  ['s', 0, false], ['š', 0, false],
];

// LatvianStemmer.stem: s is the term as an array of UTF-16 code units (one-char strings),
// modified in place; returns the new length.
function lvStem(s, len) {
  const nv = numVowels(s, len);
  for (const [affix, vc, palatalizes] of AFFIXES) {
    if (nv > vc && len >= affix.length + 3 && endsWith(s, len, affix)) {
      len -= affix.length;
      return palatalizes ? unpalatalize(s, len) : len;
    }
  }
  return len;
}

// Most cases are handled except for the ambiguous ones: s -> š, t -> š, d -> ž, z -> ž.
function unpalatalize(s, len) {
  // s[len] is the first character removed: if it's -u then it's 2, 5 or 6 gen pl.,
  // and these two can only apply then.
  if (s[len] === 'u') {
    if (endsWith(s, len, 'kš')) { // kš -> kst
      len++;
      s[len - 2] = 's';
      s[len - 1] = 't';
      return len;
    }
    if (endsWith(s, len, 'ņņ')) { // ņņ -> nn
      s[len - 2] = 'n';
      s[len - 1] = 'n';
      return len;
    }
  }
  if (endsWith(s, len, 'pj') || endsWith(s, len, 'bj') || endsWith(s, len, 'mj') || endsWith(s, len, 'vj')) {
    return len - 1; // labial consonant
  } else if (endsWith(s, len, 'šņ')) {
    s[len - 2] = 's'; s[len - 1] = 'n'; return len;
  } else if (endsWith(s, len, 'žņ')) {
    s[len - 2] = 'z'; s[len - 1] = 'n'; return len;
  } else if (endsWith(s, len, 'šļ')) {
    s[len - 2] = 's'; s[len - 1] = 'l'; return len;
  } else if (endsWith(s, len, 'žļ')) {
    s[len - 2] = 'z'; s[len - 1] = 'l'; return len;
  } else if (endsWith(s, len, 'ļņ')) {
    s[len - 2] = 'l'; s[len - 1] = 'n'; return len;
  } else if (endsWith(s, len, 'ļļ')) {
    s[len - 2] = 'l'; s[len - 1] = 'l'; return len;
  } else if (s[len - 1] === 'č') {
    s[len - 1] = 'c'; return len;
  } else if (s[len - 1] === 'ļ') {
    s[len - 1] = 'l'; return len;
  } else if (s[len - 1] === 'ņ') {
    s[len - 1] = 'n'; return len;
  }
  return len;
}

// Count the vowels; the remaining stem must keep at least one.
const VOWELS = new Set(['a', 'e', 'i', 'o', 'u', 'ā', 'ī', 'ē', 'ū']);
function numVowels(s, len) {
  let n = 0;
  for (let i = 0; i < len; i++) if (VOWELS.has(s[i])) n++;
  return n;
}

export function stem(word) {
  const s = lowerCase(word).split(''); // split('') yields UTF-16 code units, like char[]
  return s.slice(0, lvStem(s, s.length)).join('');
}

// Slovak: the chain Wikimedia documents for its Slovak stemmer after the tokenizer, ported to JavaScript: Lucene's
// LowerCaseFilter (CharacterUtils.toLowerCase), then SlovakStemmer from Wikimedia's search-extra
// (opensearch-extra-analysis-slovak, commit 0202434), with Lucene's util/StemmerUtil. Strings are handled as UTF-16
// code units, like Java's char[].
// SlovakStemmer is licensed by the Wikimedia Foundation under the Apache License, Version 2.0 (LICENSE.apache,
// NOTICE). It is based on Lucene's Light Stemmer for Czech, and its Slovak suffixes are adapted from stemm-sk,
// Copyright (c) 2015 Marek Šuppa, under the MIT License, whose notice is in NOTICE. This port is a derivative work
// under the same licences.
// The analyzer passes stem() one word, as src/normalize.ts finds and lowercases it; Lucene's own lowercasing,
// with Java 21's tables, runs again here. tools/vendor-ported.mjs checks the port against Wikimedia's Java code.

import { lowerCase } from './java-char.js';

// StemmerUtil.endsWith(char[] s, int len, String suffix)
function endsWith(s, len, suffix) {
  const n = suffix.length;
  if (n > len) return false;
  for (let i = n - 1; i >= 0; i--) if (s[len - (n - i)] !== suffix[i]) return false;
  return true;
}

// StemmerUtil.startsWith(char[] s, int len, String prefix)
function startsWith(s, len, prefix) {
  const n = prefix.length;
  if (n > len) return false;
  for (let i = 0; i < n; i++) if (s[i] !== prefix[i]) return false;
  return true;
}

// StemmerUtil.deleteN(char[] s, int pos, int len, int nChars): removes nChars at pos, returns the new length.
function deleteN(s, pos, len, nChars) {
  for (let i = pos; i < len - nChars; i++) s[i] = s[i + nChars];
  return len - nChars;
}

const anyEnd = (s, len, suffixes) => suffixes.some((x) => endsWith(s, len, x));

// SlovakStemmer.stem: s is the term as an array of UTF-16 code units (one-char strings), modified in place;
// returns the new length. Input is expected to be lowercase, with its diacritics.
function skStem(s, len) {
  len = removeCase(s, len);
  len = removePossessives(s, len);
  return removePrefixes(s, len);
}

function removePrefixes(s, len) {
  if (len > 5 && startsWith(s, len, 'naj')) return deleteN(s, 0, len, 3);
  return len;
}

function removeCase(s, len) {
  if (len > 7 && endsWith(s, len, 'atoch')) return len - 5;
  if (len > 6 && endsWith(s, len, 'aťom')) return palatalize(s, len - 3);
  if (len > 5) {
    if (anyEnd(s, len, ['och', 'ich', 'ích', 'ého', 'ami', 'emi', 'ému', 'ete', 'eti', 'iho', 'ího', 'ími', 'imu', 'aťa'])) {
      return palatalize(s, len - 2);
    }
    if (anyEnd(s, len, ['ách', 'ata', 'aty', 'ých', 'ové', 'ovi', 'ými'])) return len - 3;
  }
  if (len > 4) {
    if (endsWith(s, len, 'om')) return palatalize(s, len - 1);
    if (anyEnd(s, len, ['es', 'ém', 'ím'])) return palatalize(s, len - 2);
    if (anyEnd(s, len, ['úm', 'at', 'ám', 'os', 'us', 'ým', 'mi', 'ou', 'ej'])) return len - 2;
  }
  if (len > 3) {
    switch (s[len - 1]) {
      case 'e':
      case 'i':
      case 'í':
        return palatalize(s, len);
      case 'ú':
      case 'y':
      case 'a':
      case 'o':
      case 'á':
      case 'é':
      case 'ý':
        return len - 1;
      default:
    }
  }
  return len;
}

function removePossessives(s, len) {
  if (len > 5) {
    if (endsWith(s, len, 'ov')) return len - 2;
    if (endsWith(s, len, 'in')) return palatalize(s, len - 1);
  }
  return len;
}

// The Java asserts len > 3, but Java runs with assertions off by default, and removeCase calls this with 3 for a
// five-letter word ending in es, ém or ím. The port doesn't check either.
function palatalize(s, len) {
  if (anyEnd(s, len, ['ci', 'ce', 'či', 'če'])) { // [cč][ie] -> k
    s[len - 2] = 'k';
  } else if (anyEnd(s, len, ['zi', 'ze', 'ži', 'že'])) { // [zž][ie] -> h
    s[len - 2] = 'h';
  } else if (anyEnd(s, len, ['čte', 'čti', 'čtí'])) { // čt[eií] -> ck
    s[len - 3] = 'c';
    s[len - 2] = 'k';
  } else if (anyEnd(s, len, ['šte', 'šti', 'ští'])) { // št[eií] -> sk
    s[len - 3] = 's';
    s[len - 2] = 'k';
  }
  return len - 1;
}

export function stem(word) {
  const s = lowerCase(word).split(''); // split('') yields UTF-16 code units, like char[]
  return s.slice(0, skStem(s, s.length)).join('');
}

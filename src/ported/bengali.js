// Bengali: BengaliAnalyzer's chain after its tokenizer, ported to JavaScript from Apache Lucene 10.6.1:
// LowerCaseFilter -> DecimalDigitFilter -> IndicNormalizationFilter -> BengaliNormalizationFilter -> BengaliStemFilter
// (bn/BengaliAnalyzer, bn/BengaliNormalizer, bn/BengaliStemmer; the shared parts are in lucene-core.js and indic.js).
// Stop words are left to this package. Each step edits a char[] (an array of UTF-16 code units) in place and returns
// the new length, as in the Java.
// Lucene is Copyright The Apache Software Foundation and licensed under the Apache License, Version 2.0
// (LICENSE.apache, NOTICE); this port is a derivative work under the same licence.
// The analyzer passes stem() one word, as src/normalize.ts finds and lowercases it; Lucene's own lowercasing,
// with Java 21's tables, runs again here. tools/vendor-ported.mjs checks the port against Lucene itself.

import { lowerCase, decimalDigit } from './lucene-core.js';
import { indicNormalize, endsWith, del, toChars, fromChars } from './indic.js';

/** BengaliNormalizer.normalize(char[] s, int len) */
export function normalize(s, len) {
  for (let i = 0; i < len; i++) {
    switch (s[i]) {
      // delete Chandrabindu
      case 0x0981:
        len = del(s, i, len);
        i--;
        break;

      // DirghoI kar -> RosshoI kar
      case 0x09c0:
        s[i] = 0x09bf;
        break;

      // DirghoU kar -> RosshoU kar
      case 0x09c2:
        s[i] = 0x09c1;
        break;

      // Khio (Ka + Hoshonto + Murdorno Sh). Lucene tests s[i + 2] against U+09BF (vowel sign I), not U+09B7 (ssa).
      case 0x0995:
        if (i + 2 < len && s[i + 1] === 0x09cd && s[i + 2] === 0x09bf) {
          if (i === 0) {
            s[i] = 0x0996;
            len = del(s, i + 2, len);
            len = del(s, i + 1, len);
          } else {
            s[i + 1] = 0x0996;
            len = del(s, i + 2, len);
          }
        }
        break;

      // Nga to Anusvara
      case 0x0999:
        s[i] = 0x0982;
        break;

      // Ja Phala
      case 0x09af:
        if (i - 2 === 0 && s[i - 1] === 0x09cd) {
          s[i - 1] = 0x09c7;

          if (i + 1 < len && s[i + 1] === 0x09be) {
            len = del(s, i + 1, len);
          }
          len = del(s, i, len);
          i--;
        } else if (i - 1 >= 0 && s[i - 1] === 0x09cd) {
          len = del(s, i, len);
          len = del(s, i - 1, len);
          i -= 2;
        }
        break;

      // Ba Phalaa
      case 0x09ac:
        if ((i >= 1 && s[i - 1] !== 0x09cd) || i === 0) {
          break;
        }
        if (i - 2 === 0) {
          len = del(s, i, len);
          len = del(s, i - 1, len);
          i -= 2;
        } else if (i - 5 >= 0 && s[i - 3] === 0x09cd) {
          len = del(s, i, len);
          len = del(s, i - 1, len);
          i -= 2;
        } else if (i - 2 >= 0) {
          s[i - 1] = s[i - 2];
          len = del(s, i, len);
          i--;
        }
        break;

      // Visarga
      case 0x0983:
        if (i === len - 1) {
          if (len <= 3) {
            s[i] = 0x09b9;
          } else {
            len = del(s, i, len);
          }
        } else {
          s[i] = s[i + 1];
        }
        break;

      // All sh
      case 0x09b6:
      case 0x09b7:
        s[i] = 0x09b8;
        break;

      // check na
      case 0x09a3:
        s[i] = 0x09a8;
        break;

      // check ra
      case 0x09dc:
      case 0x09dd:
        s[i] = 0x09b0;
        break;

      case 0x09ce:
        s[i] = 0x09a4;
        break;

      default:
        break;
    }
  }

  return len;
}

// BengaliStemmer: [minimum length exclusive, suffixes]; the first group with a matching suffix strips that many chars.
// Strings exactly as in the Java source (U+09DF, precomposed YYA, is written \u09DF: editors and NFC turn it into U+09AF U+09BC). Order and duplicates kept.
const RULES = [
  [9, 8, ['ি\u09DFাছিলাম', 'িতেছিলাম', 'িতেছিলেন', 'ইতেছিলেন', 'ি\u09DFাছিলেন', 'ই\u09DFাছিলেন']],
  [8, 7, ['িতেছিলি', 'িতেছিলে', 'ি\u09DFাছিলা', 'ি\u09DFাছিলে', 'িতেছিলা', 'ি\u09DFাছিলি', '\u09DFেদেরকে']],
  [7, 6, ['িতেছিস', 'িতেছেন', 'ি\u09DFাছিস', 'ি\u09DFাছেন', 'েছিলাম', 'েছিলেন', 'েদেরকে']],
  [6, 5, ['িতেছি', 'িতেছা', 'িতেছে', 'ছিলাম', 'ছিলেন', 'ি\u09DFাছি', 'ি\u09DFাছা', 'ি\u09DFাছে', 'েছিলে', 'েছিলা', '\u09DFেদের', 'দেরকে']],
  [5, 4, ['িলাম', 'িলেন', 'িতাম', 'িতেন', 'িবেন', 'ছিলি', 'ছিলে', 'ছিলা', 'তেছে', 'িতেছ', 'খানা', 'খানি', 'গুলো', 'গুলি', '\u09DFেরা', 'েদের']],
  [4, 3, ['লাম', 'িলি', 'ইলি', 'িলে', 'ইলে', 'লেন', 'িলা', 'ইলা', 'তাম', 'িতি', 'ইতি', 'িতে', 'ইতে', 'তেন', 'িতা', 'িবা', 'ইবা', 'িবি', 'ইবি', 'বেন', 'িবে', 'ইবে', 'ছেন', '\u09DFোন', '\u09DFের', 'েরা', 'দের']],
  [3, 2, ['িস', 'েন', 'লি', 'লে', 'লা', 'তি', 'তে', 'তা', 'বি', 'বে', 'বা', 'ছি', 'ছা', 'ছে', 'ুন', 'ুক', 'টা', 'টি', 'নি', 'ের', 'তে', 'রা', 'কে']],
  [2, 1, ['ি', 'ী', 'া', 'ো', 'ে', 'ব', 'ত']],
];

/** BengaliStemmer.stem(char[] buffer, int len) */
export function stemChars(buffer, len) {
  for (const [min, strip, suffixes] of RULES)
    if (len > min && suffixes.some((x) => endsWith(buffer, len, x))) return len - strip;
  return len;
}

/** One StandardTokenizer token through the whole BengaliAnalyzer chain. */
export function stem(word) {
  const s = toChars(word);
  let len = s.length;
  lowerCase(s, 0, len);
  len = decimalDigit(s, len);
  len = indicNormalize(s, len);
  len = normalize(s, len);
  len = stemChars(s, len);
  return fromChars(s, len);
}

/** The chain's parts on their own, for Lucene's tests of each (test/ported.test.ts). */
export const parts = {
  normalize: (word) => {
    const s = toChars(word);
    return fromChars(s, normalize(s, s.length));
  },
  stem: (word) => {
    const s = toChars(word);
    return fromChars(s, stemChars(s, s.length));
  },
  analyzerNormalize: (word) => {
    const s = toChars(word);
    let len = s.length;
    lowerCase(s, 0, len);
    len = decimalDigit(s, len);
    len = indicNormalize(s, len);
    len = normalize(s, len);
    return fromChars(s, len);
  },
};

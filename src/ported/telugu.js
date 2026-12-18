// Telugu: TeluguAnalyzer's chain after its tokenizer, ported to JavaScript from Apache Lucene 10.6.1:
// DecimalDigitFilter -> IndicNormalizationFilter -> TeluguNormalizationFilter -> TeluguStemFilter, with no lowercasing
// (te/TeluguAnalyzer, te/TeluguNormalizer, te/TeluguStemmer; the shared parts are in lucene-core.js and indic.js).
// Stop words are left to this package. Each step edits a char[] (an array of UTF-16 code units) in place and returns
// the new length, as in the Java.
// Lucene is Copyright The Apache Software Foundation and licensed under the Apache License, Version 2.0
// (LICENSE.apache, NOTICE); this port is a derivative work under the same licence.
// The analyzer passes stem() one word, as src/normalize.ts finds and lowercases it. tools/vendor-ported.mjs checks
// the port against Lucene itself.

import { decimalDigit } from './lucene-core.js';
import { indicNormalize, endsWith, del, toChars, fromChars } from './indic.js';

/** TeluguNormalizer.normalize(char[] s, int len) */
export function normalize(s, len) {
  for (let i = 0; i < len; i++) {
    switch (s[i]) {
      // candrabindu (U+0C00 and U+0C01) -> bindu (U+0C02)
      case 0x0c00:
      case 0x0c01:
        s[i] = 0x0c02;
        break;
      // delete visarga (U+0C03)
      case 0x0c03:
        len = del(s, i, len);
        i--;
        break;

      // zwj/zwnj -> delete
      case 0x200d:
      case 0x200c:
        len = del(s, i, len);
        i--;
        break;

      // long -> short vowels
      case 0x0c14: s[i] = 0x0c13; break; // AU -> OO
      case 0x0c10: s[i] = 0x0c0f; break; // AI -> EE
      case 0x0c06: s[i] = 0x0c05; break; // AA -> A
      case 0x0c08: s[i] = 0x0c07; break; // II -> I
      case 0x0c0a: s[i] = 0x0c09; break; // UU -> U

      // long -> short vowel signs (matras)
      case 0x0c40: s[i] = 0x0c3f; break; // II -> I
      case 0x0c42: s[i] = 0x0c41; break; // UU -> U
      case 0x0c47: s[i] = 0x0c46; break; // EE -> E
      case 0x0c4b: s[i] = 0x0c4a; break; // OO -> O

      // decomposed diphthong (E + AI length mark) -> precomposed diphthong vowel sign AI
      case 0x0c46:
        if (i + 1 < len && s[i + 1] === 0x0c56) {
          s[i] = 0x0c48;
          len = del(s, i + 1, len);
        }
        break;
      // composed oo or au -> oo or au
      case 0x0c12:
        if (i + 1 < len && s[i + 1] === 0x0c55) {
          // (O + length mark) -> OO
          s[i] = 0x0c13;
          len = del(s, i + 1, len);
        } else if (i + 1 < len && s[i + 1] === 0x0c4c) {
          // (O + vowel sign AU) -> AU
          s[i] = 0x0c14;
          len = del(s, i + 1, len);
        }
        break;

      default:
        break;
    }
  }

  return len;
}

// TeluguStemmer: [minimum length exclusive, chars to strip, suffixes], tried in order. Order and duplicates as in Java.
const RULES = [
  [5, 4, ['ళ్ళు', 'డ్లు']],
  [3, 2, ['డు', 'ము', 'వు', 'లు', 'ని', 'ను', 'చే', 'కై', 'లో', 'డు', 'ది', 'కి', 'సు', 'వై', 'పై']],
  [2, 1, ['ి', 'ీ', 'ు', 'ూ', 'ె', 'ే', 'ొ', 'ో', 'ా']],
];

/** TeluguStemmer.stem(char[] buffer, int len) */
export function stemChars(buffer, len) {
  for (const [min, strip, suffixes] of RULES)
    if (len > min && suffixes.some((x) => endsWith(buffer, len, x))) return len - strip;
  return len;
}

/** One StandardTokenizer token through the whole TeluguAnalyzer chain. */
export function stem(word) {
  const s = toChars(word);
  let len = s.length;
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
    len = decimalDigit(s, len);
    len = indicNormalize(s, len);
    len = normalize(s, len);
    return fromChars(s, len);
  },
};

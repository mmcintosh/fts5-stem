// Lucene's IndicNormalizer (IndicNormalizationFilter), and the StemmerUtil helpers the Bengali and Telugu ports
// share, ported to JavaScript from Apache Lucene 10.6.1: in/IndicNormalizer.java, util/StemmerUtil.java (endsWith,
// delete). As in the Java, functions take a char[] (an array of UTF-16 code units) and a length, edit the array in
// place and return the new length.
// Lucene is Copyright The Apache Software Foundation and licensed under the Apache License, Version 2.0
// (LICENSE.apache, NOTICE); this port is a derivative work under the same licence.

// StemmerUtil.endsWith(char[] s, int len, String suffix)
export function endsWith(s, len, suffix) {
  const n = suffix.length;
  if (n > len) return false;
  for (let i = n - 1; i >= 0; i--) if (s[len - (n - i)] !== suffix.charCodeAt(i)) return false;
  return true;
}

// StemmerUtil.delete(char[] s, int pos, int len)
export function del(s, pos, len) {
  if (pos < len - 1) s.copyWithin(pos, pos + 1, len);
  return len - 1;
}

// String -> char[] and back (Java's char is a UTF-16 code unit, as are JS string indices).
export const toChars = (str) => Array.from({ length: str.length }, (_, i) => str.charCodeAt(i));
export const fromChars = (s, len) => {
  let out = '';
  for (let i = 0; i < len; i++) out += String.fromCharCode(s[i]);
  return out;
};

// The nine Character.UnicodeBlocks IndicNormalizer knows are contiguous 128-code-point blocks from U+0900 to U+0D7F,
// in this order; each block's flag is 1 << index and its base is 0x0900 + 0x80 * index.
const DEVANAGARI = 1, BENGALI = 2, GURMUKHI = 4, GUJARATI = 8, ORIYA = 16, TAMIL = 32, TELUGU = 64, KANNADA = 128, MALAYALAM = 256;
// Character.UnicodeBlock.of(c) for those blocks: 0..8, or -1 for any other block (or none).
const blockOf = (c) => (c >= 0x0900 && c <= 0x0d7f ? (c - 0x0900) >> 7 : -1);

// {ch1, ch2, ch3, res, flags}: offsets into the script's block; -1 is "none", 0xFF is ZWJ. Same order as the Java.
const decompositions = [
  /* devanagari, gujarati vowel candra O */ [0x05, 0x3e, 0x45, 0x11, DEVANAGARI | GUJARATI],
  /* devanagari short O */ [0x05, 0x3e, 0x46, 0x12, DEVANAGARI],
  /* devanagari, gujarati letter O */ [0x05, 0x3e, 0x47, 0x13, DEVANAGARI | GUJARATI],
  /* devanagari letter AI, gujarati letter AU */ [0x05, 0x3e, 0x48, 0x14, DEVANAGARI | GUJARATI],
  /* devanagari, bengali, gurmukhi, gujarati, oriya AA */ [0x05, 0x3e, -1, 0x06, DEVANAGARI | BENGALI | GURMUKHI | GUJARATI | ORIYA],
  /* devanagari letter candra A */ [0x05, 0x45, -1, 0x72, DEVANAGARI],
  /* gujarati vowel candra E */ [0x05, 0x45, -1, 0x0d, GUJARATI],
  /* devanagari letter short A */ [0x05, 0x46, -1, 0x04, DEVANAGARI],
  /* gujarati letter E */ [0x05, 0x47, -1, 0x0f, GUJARATI],
  /* gurmukhi, gujarati letter AI */ [0x05, 0x48, -1, 0x10, GURMUKHI | GUJARATI],
  /* devanagari, gujarati vowel candra O */ [0x05, 0x49, -1, 0x11, DEVANAGARI | GUJARATI],
  /* devanagari short O */ [0x05, 0x4a, -1, 0x12, DEVANAGARI],
  /* devanagari, gujarati letter O */ [0x05, 0x4b, -1, 0x13, DEVANAGARI | GUJARATI],
  /* devanagari letter AI, gurmukhi letter AU, gujarati letter AU */ [0x05, 0x4c, -1, 0x14, DEVANAGARI | GURMUKHI | GUJARATI],
  /* devanagari, gujarati vowel candra O */ [0x06, 0x45, -1, 0x11, DEVANAGARI | GUJARATI],
  /* devanagari short O */ [0x06, 0x46, -1, 0x12, DEVANAGARI],
  /* devanagari, gujarati letter O */ [0x06, 0x47, -1, 0x13, DEVANAGARI | GUJARATI],
  /* devanagari letter AI, gujarati letter AU */ [0x06, 0x48, -1, 0x14, DEVANAGARI | GUJARATI],
  /* malayalam letter II */ [0x07, 0x57, -1, 0x08, MALAYALAM],
  /* devanagari letter UU */ [0x09, 0x41, -1, 0x0a, DEVANAGARI],
  /* tamil, malayalam letter UU (some styles) */ [0x09, 0x57, -1, 0x0a, TAMIL | MALAYALAM],
  /* malayalam letter AI */ [0x0e, 0x46, -1, 0x10, MALAYALAM],
  /* devanagari candra E */ [0x0f, 0x45, -1, 0x0d, DEVANAGARI],
  /* devanagari short E */ [0x0f, 0x46, -1, 0x0e, DEVANAGARI],
  /* devanagari AI */ [0x0f, 0x47, -1, 0x10, DEVANAGARI],
  /* oriya AI */ [0x0f, 0x57, -1, 0x10, ORIYA],
  /* malayalam letter OO */ [0x12, 0x3e, -1, 0x13, MALAYALAM],
  /* telugu, kannada letter AU */ [0x12, 0x4c, -1, 0x14, TELUGU | KANNADA],
  /* telugu letter OO */ [0x12, 0x55, -1, 0x13, TELUGU],
  /* tamil, malayalam letter AU */ [0x12, 0x57, -1, 0x14, TAMIL | MALAYALAM],
  /* oriya letter AU */ [0x13, 0x57, -1, 0x14, ORIYA],
  /* devanagari qa */ [0x15, 0x3c, -1, 0x58, DEVANAGARI],
  /* devanagari, gurmukhi khha */ [0x16, 0x3c, -1, 0x59, DEVANAGARI | GURMUKHI],
  /* devanagari, gurmukhi ghha */ [0x17, 0x3c, -1, 0x5a, DEVANAGARI | GURMUKHI],
  /* devanagari, gurmukhi za */ [0x1c, 0x3c, -1, 0x5b, DEVANAGARI | GURMUKHI],
  /* devanagari dddha, bengali, oriya rra */ [0x21, 0x3c, -1, 0x5c, DEVANAGARI | BENGALI | ORIYA],
  /* devanagari, bengali, oriya rha */ [0x22, 0x3c, -1, 0x5d, DEVANAGARI | BENGALI | ORIYA],
  /* malayalam chillu nn */ [0x23, 0x4d, 0xff, 0x7a, MALAYALAM],
  /* bengali khanda ta */ [0x24, 0x4d, 0xff, 0x4e, BENGALI],
  /* devanagari nnna */ [0x28, 0x3c, -1, 0x29, DEVANAGARI],
  /* malayalam chillu n */ [0x28, 0x4d, 0xff, 0x7b, MALAYALAM],
  /* devanagari, gurmukhi fa */ [0x2b, 0x3c, -1, 0x5e, DEVANAGARI | GURMUKHI],
  /* devanagari, bengali yya */ [0x2f, 0x3c, -1, 0x5f, DEVANAGARI | BENGALI],
  /* telugu letter vocalic R */ [0x2c, 0x41, 0x41, 0x0b, TELUGU],
  /* devanagari rra */ [0x30, 0x3c, -1, 0x31, DEVANAGARI],
  /* malayalam chillu rr */ [0x30, 0x4d, 0xff, 0x7c, MALAYALAM],
  /* malayalam chillu l */ [0x32, 0x4d, 0xff, 0x7d, MALAYALAM],
  /* devanagari llla */ [0x33, 0x3c, -1, 0x34, DEVANAGARI],
  /* malayalam chillu ll */ [0x33, 0x4d, 0xff, 0x7e, MALAYALAM],
  /* telugu letter MA */ [0x35, 0x41, -1, 0x2e, TELUGU],
  /* devanagari, gujarati vowel sign candra O */ [0x3e, 0x45, -1, 0x49, DEVANAGARI | GUJARATI],
  /* devanagari vowel sign short O */ [0x3e, 0x46, -1, 0x4a, DEVANAGARI],
  /* devanagari, gujarati vowel sign O */ [0x3e, 0x47, -1, 0x4b, DEVANAGARI | GUJARATI],
  /* devanagari, gujarati vowel sign AU */ [0x3e, 0x48, -1, 0x4c, DEVANAGARI | GUJARATI],
  /* kannada vowel sign II */ [0x3f, 0x55, -1, 0x40, KANNADA],
  /* gurmukhi vowel sign UU (when stacking) */ [0x41, 0x41, -1, 0x42, GURMUKHI],
  /* tamil, malayalam vowel sign O */ [0x46, 0x3e, -1, 0x4a, TAMIL | MALAYALAM],
  /* kannada vowel sign OO */ [0x46, 0x42, 0x55, 0x4b, KANNADA],
  /* kannada vowel sign O */ [0x46, 0x42, -1, 0x4a, KANNADA],
  /* malayalam vowel sign AI (if reordered twice) */ [0x46, 0x46, -1, 0x48, MALAYALAM],
  /* telugu, kannada vowel sign EE */ [0x46, 0x55, -1, 0x47, TELUGU | KANNADA],
  /* telugu, kannada vowel sign AI */ [0x46, 0x56, -1, 0x48, TELUGU | KANNADA],
  /* tamil, malayalam vowel sign AU */ [0x46, 0x57, -1, 0x4c, TAMIL | MALAYALAM],
  /* bengali, oriya vowel sign O, tamil, malayalam vowel sign OO */ [0x47, 0x3e, -1, 0x4b, BENGALI | ORIYA | TAMIL | MALAYALAM],
  /* bengali, oriya vowel sign AU */ [0x47, 0x57, -1, 0x4c, BENGALI | ORIYA],
  /* kannada vowel sign OO */ [0x4a, 0x55, -1, 0x4b, KANNADA],
  /* gurmukhi letter I */ [0x72, 0x3f, -1, 0x07, GURMUKHI],
  /* gurmukhi letter II */ [0x72, 0x40, -1, 0x08, GURMUKHI],
  /* gurmukhi letter EE */ [0x72, 0x47, -1, 0x0f, GURMUKHI],
  /* gurmukhi letter U */ [0x73, 0x41, -1, 0x09, GURMUKHI],
  /* gurmukhi letter UU */ [0x73, 0x42, -1, 0x0a, GURMUKHI],
  /* gurmukhi letter OO */ [0x73, 0x4b, -1, 0x13, GURMUKHI],
];

// ScriptData.decompMask per block: the first offsets of the decompositions that apply to it.
const decompMask = Array.from({ length: 9 }, (_, b) => {
  const m = new Set();
  for (const d of decompositions) if (d[4] & (1 << b)) m.add(d[0]);
  return m;
});

/** IndicNormalizer.normalize(char[] text, int len): returns the new length. */
export function indicNormalize(text, len) {
  for (let i = 0; i < len; i++) {
    const block = blockOf(text[i]);
    if (block >= 0) {
      const ch = text[i] - (0x0900 + 0x80 * block);
      if (decompMask[block].has(ch)) len = compose(ch, block, text, i, len);
    }
  }
  return len;
}

// IndicNormalizer.compose: compose into standard form any compositions in the decompositions table.
function compose(ch0, block0, text, pos, len) {
  if (pos + 1 >= len) /* need at least 2 chars! */ return len;
  const base = 0x0900 + 0x80 * block0, flag = 1 << block0;

  const ch1 = text[pos + 1] - base;
  const block1 = blockOf(text[pos + 1]);
  if (block1 !== block0) /* needs to be the same writing system */ return len;

  let ch2 = -1;
  if (pos + 2 < len) {
    ch2 = text[pos + 2] - base;
    const block2 = blockOf(text[pos + 2]);
    if (text[pos + 2] === 0x200d) ch2 = 0xff; // ZWJ
    else if (block2 !== block1) ch2 = -1; // still allow a 2-char match
  }

  for (const d of decompositions)
    if (d[0] === ch0 && (d[4] & flag) !== 0) {
      if (d[1] === ch1 && (d[2] < 0 || d[2] === ch2)) {
        text[pos] = base + d[3];
        len = del(text, pos + 1, len);
        if (d[2] >= 0) len = del(text, pos + 1, len);
        return len;
      }
    }

  return len;
}

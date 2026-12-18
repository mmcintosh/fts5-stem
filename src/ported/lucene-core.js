// Two filters from lucene-core 10.6.1, on a char[] (an array of UTF-16 code units) and a length, as in the Java:
// CharacterUtils.toLowerCase (LowerCaseFilter) and core/DecimalDigitFilter. Java's Character methods come from
// java-char.js.
// Lucene is Copyright The Apache Software Foundation and licensed under the Apache License, Version 2.0
// (LICENSE.apache, NOTICE); this port is a derivative work under the same licence.

import { toLowerCase, digitValue } from './java-char.js';
import { del } from './indic.js';

// Character.codePointAt(char[] a, int index, int limit)
function codePointAt(a, i, limit) {
  const c = a[i];
  if (c >= 0xd800 && c <= 0xdbff && i + 1 < limit) {
    const d = a[i + 1];
    if (d >= 0xdc00 && d <= 0xdfff) return ((c - 0xd800) << 10) + (d - 0xdc00) + 0x10000;
  }
  return c;
}

// Character.toChars(int cp, char[] dst, int index): returns the number of chars written.
function toChars(cp, dst, i) {
  if (cp < 0x10000) { dst[i] = cp; return 1; }
  cp -= 0x10000;
  dst[i] = 0xd800 + (cp >> 10);
  dst[i + 1] = 0xdc00 + (cp & 0x3ff);
  return 2;
}

/** CharacterUtils.toLowerCase(char[] buffer, int offset, int limit), i.e. LowerCaseFilter. Length never changes. */
export function lowerCase(buffer, offset, limit) {
  for (let i = offset; i < limit; i++) {
    const c = buffer[i];
    if (c > 127) { // non-ASCII: switch to full Unicode path from here onward
      while (i < limit) i += toChars(toLowerCase(codePointAt(buffer, i, limit)), buffer, i);
      return;
    } else if (c >= 0x41 && c <= 0x5a) {
      buffer[i] = c | 32; // set bit 5 to lowercase ASCII
    }
  }
}

/** DecimalDigitFilter: folds every Unicode decimal digit (Nd) outside Basic Latin to 0-9. Returns the new length. */
export function decimalDigit(buffer, length) {
  for (let i = 0; i < length; i++) {
    const ch = codePointAt(buffer, i, length);
    // look for digits outside of basic latin
    const v = ch > 0x7f ? digitValue(ch) : -1;
    if (v >= 0) {
      // replace with equivalent basic latin digit
      buffer[i] = 0x30 + v;
      // if the original was supplementary, shrink the string
      if (ch > 0xffff) length = del(buffer, i + 1, length);
    }
  }
  return length;
}

import type { Analyzer, TextInput } from './analyzer';
import type { Languages, PlannedTerm } from './search';
import { foldToken, UNSPACED, WORDS } from './normalize';

/** A stretch of text that the search matched: offsets into the text, end exclusive. */
export interface HighlightRange {
  /** Where the match starts in the text, in UTF-16 code units. */
  readonly start: number;
  /** Where it ends, exclusive. */
  readonly end: number;
}

/** A piece of text, marked when the search matched it. Plain text, never HTML. */
export interface HighlightPiece {
  /** A piece of the text, as it is there: plain text, not HTML. */
  readonly text: string;
  /** Whether the query matched it: wrap it in `<mark>`. */
  readonly hit: boolean;
}

/** How {@link Highlighter.snippet} cuts the text. */
export interface SnippetOptions {
  /** The longest snippet, in characters (UTF-16 code units), not counting the ellipses. Default 200. */
  maxLength?: number;
  /** Put before or after a snippet that doesn't start or end with the text. Default `…`. */
  ellipsis?: string;
}

/**
 * Marks what a query matched in a row's text, as {@link SearchTable.match} built it: words matched
 * exactly (ignoring case and accents) or through their stems, quoted phrases where their words
 * come in order, and the prefix being typed. Excluded words and stop words left out of the query
 * are not marked. From {@link SearchTable.highlighter}; make one per query and use it for every
 * row and column.
 *
 * It follows the tokenizer the README documents ({@link TOKENIZER}): with another tokenizer, what
 * it marks as exact matches may differ from what FTS5 matched.
 */
export interface Highlighter {
  /**
   * The matched stretches of the text, in order, not overlapping. A word matched through its
   * stem is marked whole; a phrase is marked from its first word to its last.
   * @param languages The row's languages, as given to insertParams, when they differ from the
   *   query's: a word is matched through the stems the row was indexed with.
   */
  ranges(text: TextInput, languages?: Languages): HighlightRange[];
  /** The whole text, in pieces, each marked when the search matched it. */
  pieces(text: TextInput, languages?: Languages): HighlightPiece[];
  /**
   * A part of the text around the matches, at most `maxLength` characters, in pieces: the window
   * with the most different query terms, cut at word boundaries. Short text is returned whole.
   * @param languages The row's languages, as for {@link Highlighter.ranges}; `undefined` for the query's.
   */
  snippet(text: TextInput, languages?: Languages, options?: SnippetOptions): HighlightPiece[];
}

/**
 * The code points FTS5 separates tokens on, under TOKENIZER: those its Unicode 6.1 tables know and
 * that aren't letters, numbers, private use characters or marks. A character added to Unicode since,
 * such as a newer emoji or currency sign, stays inside a token, as in FTS5, whatever the runtime's
 * Unicode version. Each range is the gap after the one before (from -1), in base 36, then "-" and its
 * length less one. test/fold.test.ts checks it against SQLite for every code point.
 */
const FTS5_SEPARATORS =
  '0-1b a-6 q-5 q-1a 1-6 2 1-2 2 3 n v cq-3 c-d 5-6 1 1-g 39 8 5-1 1 32 3v 5z-5 15-1 4 1a 1 2 2 18-1 b-4 1-9 b 2-1 22-3 2u 8-1 a j-1 1-d 1 6e-3 1i-e v 79-1 a 3l-1 6-1 6s-1 3i 3m-7 3o 6x 3e 22 f a-1 4l-m 2-5 k 1 1 1-3 1z 1k-7 1-5 1-c 33-5 26-1 2j h0-8 13-9 2u h8-1 h q-1 26-2 1z-1 4d-2 1-3 10-a 3 8h 3-1 48-x u-1 3k-6 1-5 4s-g 9-8 3j-3 1n-4 1q-1 1s-7 b kp 1-2 b-2 d-2 d-2 d-1 1-2s 5-5 a-4 b-4 h-p 1y-1 1-3 1-1 a 1-2 5-5 1 1 1 4 b-1 4-4 5-3 1 1s-gz c-12 p-a 29-25 m-e7 1-38 u-qg 3-9 az-5 e-3 1-1 34 3z-1a 1-b 1w-p 1-2g c-5x q-b 4-4 3-o f 5-1 5-2 2j-1 3 2i 44-1 4-9 w-z s-u b-t 8 f-v a-12 f-1q 1-73 534-1r h3k-1i 1j-1 7h-2 2r a 37-5 8-m 9-1 2v-1 4d-3 a-3 1m-3 2e-1 14-2 1f-1 1b 2p-c g-1 3g-3 n-2 2s-1 g-1 6x fnh 3s-f ak-1 58-1 i-9 m-y 1-i 1-3 43 1-e a-6 q-5 q-a 3e-6 1-6 a-6 74-2 1g-8 1l-g 6-b 1g-18 bm 1c w6 5j v 7k-8 12 55-6 zr-6 31-6 3i-3 3l-3 3on-3 xvw-6t a-12 2-1n 5-2 6-7 8-1 7-t 4-1b y-1t 3 56-2e oa p v p v p v p v p 4ks-1 7i-17 4-2r c-e 2-d 2-e 1-e 1c-u 1-1n 4-16 23-s d-16 5-8 7-1 4u-w f-5 1-1x 3-j c-10 1-4 l-g f-1q 1 1-51 1-3 3-1p 2-3 c-n 43-1x 4-a 1c-1x 1m-37 gwi5 u-2n';
let separatorRanges: number[] | undefined;
const isSeparator = (cp: number): boolean => {
  if (cp >= 0xd800 && cp <= 0xdfff) return true; // a lone surrogate, which SQLite stores as U+FFFD
  if (!separatorRanges) {
    const ranges: number[] = [];
    let last = -1;
    for (const range of FTS5_SEPARATORS.split(' ')) {
      const [gap, extra] = range.split('-');
      const from = last + 1 + Number.parseInt(gap as string, 36);
      last = from + (extra ? Number.parseInt(extra, 36) : 0);
      ranges.push(from, last);
    }
    separatorRanges = ranges;
  }
  // Binary search over [from, to] pairs.
  let lo = 0;
  let hi = separatorRanges.length / 2 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cp < (separatorRanges[mid * 2] as number)) hi = mid - 1;
    else if (cp > (separatorRanges[mid * 2 + 1] as number)) lo = mid + 1;
    else return true;
  }
  return false;
};
const ALPHANUMERIC = /^[0-9A-Za-z]$/;
/** A token or stem as FTS5 compares it: case and accents folded ({@link foldToken}). */
export const key = foldToken;

interface Token {
  start: number;
  end: number;
  key: string;
}
interface Hit extends HighlightRange {
  term: number;
}

export const tokensOf = (text: string): Token[] => {
  const out: Token[] = [];
  let start = -1;
  const end = (at: number) => {
    if (start >= 0) out.push({ start, end: at, key: key(text.slice(start, at)) });
    start = -1;
  };
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i) as number;
    const separator = cp < 0x80 ? !ALPHANUMERIC.test(text[i] as string) : isSeparator(cp);
    if (separator) end(i);
    else if (start < 0) start = i;
    i += cp > 0xffff ? 2 : 1;
  }
  end(text.length);
  return out;
};

/** A token of a text, as {@link tokenize} finds it. */
export interface TextToken {
  /** The token as FTS5 stores it ({@link foldToken}). */
  readonly token: string;
  /** Where it starts in the text, in UTF-16 code units. */
  readonly start: number;
  /** Where it ends, exclusive. */
  readonly end: number;
}

/**
 * The tokens FTS5's unicode61 tokenizer finds in a text under {@link TOKENIZER} (runs of letters,
 * numbers, private use characters and combining marks, as its Unicode 6.1 tables have them, and of
 * characters added to Unicode since, such as newer emoji), each folded as FTS5 stores it, with its
 * place in the text. A token of marks alone folds to an empty string, as in FTS5. Checked against
 * SQLite for every code point. For text as stored (NFC). This is what the PostgreSQL and MySQL tables index
 * as a row's words, and what an adapter for another engine would index to find the rows FTS5 finds.
 */
export const tokenize = (text: string): TextToken[] => tokensOf(text).map(({ key: token, start, end }) => ({ token, start, end }));

/** Where the token's first letters that make up this much of its key end in the text, which may be decomposed. */
const endOfTyped = (text: string, { start, end }: Token, length: number) => {
  let at = start;
  let typed = 0;
  for (const [letter] of text.slice(start, end).matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    if (typed >= length) break;
    typed += key(letter).length;
    at += letter.length;
  }
  return at;
};

/** Whether the language is written without spaces, and so split into words. */
const splits = (a: Analyzer) => a.language.createSplitter !== undefined;

const asText = (value: TextInput): string => {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new TypeError(`Expected a string, got ${typeof value}`);
  return value;
};

/** Sorted, with overlapping and touching ranges joined: words written without a space between them touch. */
const merge = (hits: readonly HighlightRange[]): HighlightRange[] => {
  const sorted = [...hits].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: { start: number; end: number }[] = [];
  for (const h of sorted) {
    const last = out.at(-1);
    if (last && h.start <= last.end) last.end = Math.max(last.end, h.end);
    else out.push({ start: h.start, end: h.end });
  }
  return out;
};

const toPieces = (text: string, ranges: readonly HighlightRange[], from: number, to: number): HighlightPiece[] => {
  const pieces: HighlightPiece[] = [];
  let at = from;
  for (const r of ranges) {
    if (r.end <= from || r.start >= to) continue;
    const start = Math.max(r.start, from);
    const end = Math.min(r.end, to);
    if (start > at) pieces.push({ text: text.slice(at, start), hit: false });
    pieces.push({ text: text.slice(start, end), hit: true });
    at = end;
  }
  if (at < to) pieces.push({ text: text.slice(at, to), hit: false });
  return pieces;
};

/**
 * @param terms The positive terms of the query, as match() used them (after stop words).
 * @param queryAnalyzers The analyzers for the query's languages, as match() used them.
 * @param analyzersFor The analyzers for a row's languages.
 */
export function createHighlighter(
  terms: readonly PlannedTerm[],
  queryAnalyzers: readonly Analyzer[],
  analyzersFor: (languages: Languages) => readonly Analyzer[],
): Highlighter {
  const wanted = terms.map((t) => ({
    tokens: tokensOf(t.words.join(' ')).map((x) => x.key),
    prefix: t.prefix,
    unspaced: UNSPACED.test(t.words.at(-1) ?? ''),
    stems: new Set(t.stems.map(key)),
    // In unspaced text, what to find in a row: a phrase's words together, and other words each on its own.
    sequences: t.splits.flatMap(({ stems, prefix }) => {
      const keys = stems.map(key);
      return t.phrase ? [{ keys, prefix }] : keys.map((k, i) => ({ keys: [k], prefix: prefix && i === keys.length - 1 }));
    }),
  }));

  /** Every place the keys occur in order, the last one as a prefix if it's still being typed. */
  const find = (have: readonly Token[], keys: readonly string[], prefix: boolean, term: number, out: Hit[], typedIn = '') => {
    const n = keys.length;
    for (let i = 0; n && i + n <= have.length; i++) {
      const ok = keys.every((want, j) => {
        const { key: k } = have[i + j] as Token;
        return prefix && j === n - 1 ? k.startsWith(want) : k === want;
      });
      if (!ok) continue;
      let { end } = have[i + n - 1] as Token;
      // A whole unspaced sentence can be one of FTS5's tokens: mark only as much of it as was typed.
      if (prefix && typedIn) end = endOfTyped(typedIn, have[i + n - 1] as Token, (keys[n - 1] as string).length);
      out.push({ start: (have[i] as Token).start, end, term });
    }
  };

  const hits = (text: string, analyzers: readonly Analyzer[]): Hit[] => {
    const out: Hit[] = [];
    if (!wanted.length || !text) return out;
    const tokens = tokensOf(text);
    // Exact: the term's tokens in order, the last one as a prefix while it's being typed.
    for (const [term, w] of wanted.entries()) find(tokens, w.tokens, w.prefix, term, out, w.unspaced ? text : '');
    // Unspaced text: the words the row's languages split it into, as analyzeText indexed them.
    if (wanted.some((w) => w.sequences.length)) {
      for (const a of analyzers.filter(splits)) {
        const words = a.stemSpans(text).map(({ stem, start, end }) => ({ key: key(stem), start, end }));
        for (const [term, w] of wanted.entries()) for (const s of w.sequences) find(words, s.keys, s.prefix, term, out);
      }
    }
    // Stems: each word's stems as analyzeText indexed them, in the row's languages.
    if (wanted.some((w) => w.stems.size)) {
      for (const m of text.matchAll(WORDS)) {
        const stems = analyzers.filter((a) => !splits(a)).flatMap((a) => a.analyzeText(m[0]).split(' ')).map(key);
        for (const [term, w] of wanted.entries()) {
          if (stems.some((s) => w.stems.has(s))) out.push({ start: m.index, end: m.index + m[0].length, term });
        }
      }
    }
    return out;
  };

  const rowAnalyzers = (languages: Languages | undefined) => (languages === undefined ? queryAnalyzers : analyzersFor(languages));
  const ranges = (text: TextInput, languages?: Languages) => merge(hits(asText(text), rowAnalyzers(languages)));

  return {
    ranges,
    pieces: (text, languages) => {
      const s = asText(text);
      return toPieces(s, ranges(s, languages), 0, s.length);
    },
    snippet: (text, languages, options = {}) => {
      // Up to 0.1.0-alpha.7 the options came second and the languages third: say so, from
      // JavaScript too, rather than read one as the other.
      const isLanguage = (x: unknown) => typeof (x as { createStemmer?: unknown } | null)?.createStemmer === 'function';
      if ((languages && !Array.isArray(languages) && !isLanguage(languages)) || Array.isArray(options) || isLanguage(options)) {
        throw new TypeError('snippet() takes (text, languages, options): pass undefined for the query\'s languages');
      }
      if ('length' in options) throw new TypeError('SnippetOptions.length is now maxLength');
      const { maxLength: length = 200, ellipsis = '…' } = options;
      if (!Number.isInteger(length) || length < 1) throw new RangeError(`maxLength must be a positive integer, got ${length}`);
      const s = asText(text);
      const analyzers = rowAnalyzers(languages);
      const found = hits(s, analyzers).sort((a, b) => a.start - b.start);
      const merged = merge(found);
      if (s.length <= length) return toPieces(s, merged, 0, s.length);
      // The window with the most different terms, then the most hits; it starts a little before
      // its first hit, so the hit has some context.
      let from = 0;
      let bestTerms = -1;
      let bestHits = -1;
      for (const [i, h] of found.entries()) {
        const start = Math.max(0, Math.min(h.start - Math.floor(length / 4), s.length - length));
        // Sorted by start, so the window's hits end at the first that starts after it.
        const inside: Hit[] = [];
        for (let j = i; j < found.length && (found[j] as Hit).start < start + length; j++) {
          if ((found[j] as Hit).end <= start + length) inside.push(found[j] as Hit);
        }
        const terms = new Set(inside.map((x) => x.term)).size;
        if (terms > bestTerms || (terms === bestTerms && inside.length > bestHits)) {
          [bestTerms, bestHits, from] = [terms, inside.length, start];
        }
      }
      let to = from + length;
      // Cut at word boundaries: a word cut at either end is left out, unless that would leave
      // less than half the window (unspaced text that no language here splits has very long words).
      const splitter = analyzers.find(splits);
      const words = splitter
        ? splitter.tokenSpans(s).map((w) => [w.start, w.end] as const)
        : [...s.matchAll(WORDS)].map((m) => [m.index, m.index + m[0].length] as const);
      const split = (at: number) => words.find(([a, b]) => a < at && at < b);
      const start = from > 0 ? (split(from)?.[1] ?? from) : from;
      const end = split(to)?.[0] ?? to;
      if (end - start >= length / 2) [from, to] = [start, end];
      while (from < to && /\s/u.test(s[from] as string)) from++;
      while (to > from && /\s/u.test(s[to - 1] as string)) to--;
      const pieces = toPieces(s, merged, from, to);
      if (from > 0) pieces.unshift({ text: `${ellipsis} `, hit: false });
      if (to < s.length) pieces.push({ text: ` ${ellipsis}`, hit: false });
      return pieces;
    },
  };
}

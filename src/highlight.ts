import type { Analyzer, TextInput } from './analyzer';
import type { Languages } from './fts5';
import { foldDiacritics, WORDS } from './normalize';
import type { QueryTerm } from './query';

/** A stretch of text that the search matched: offsets into the text, end exclusive. */
export interface HighlightRange {
  readonly start: number;
  readonly end: number;
}

/** A piece of text, marked when the search matched it. Plain text, never HTML. */
export interface HighlightPiece {
  readonly text: string;
  readonly hit: boolean;
}

export interface SnippetOptions {
  /** The longest snippet, in characters, not counting the ellipses. Default 200. */
  length?: number;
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
   * A part of the text around the matches, at most `length` characters, in pieces: the window
   * with the most different query terms, cut at word boundaries. Short text is returned whole.
   */
  snippet(text: TextInput, options?: SnippetOptions, languages?: Languages): HighlightPiece[];
}

/** FTS5's tokens under TOKENIZER: runs of letters, numbers, private use characters and marks. */
const TOKENS = /[\p{L}\p{N}\p{Co}\p{M}]+/gu;
/** A token or stem as FTS5 compares it: case and accents folded. */
const key = (text: string) => foldDiacritics(text.toLowerCase());

interface Token {
  start: number;
  end: number;
  key: string;
}
interface Hit extends HighlightRange {
  term: number;
}

const tokensOf = (text: string): Token[] =>
  [...text.matchAll(TOKENS)].map((m) => ({ start: m.index, end: m.index + m[0].length, key: key(m[0]) }));

const asText = (value: TextInput): string => {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new TypeError(`Expected a string, got ${typeof value}`);
  return value;
};

/** Sorted, with overlapping ranges joined. */
const merge = (hits: readonly HighlightRange[]): HighlightRange[] => {
  const sorted = [...hits].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: { start: number; end: number }[] = [];
  for (const h of sorted) {
    const last = out.at(-1);
    if (last && h.start < last.end) last.end = Math.max(last.end, h.end);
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
  terms: readonly QueryTerm[],
  queryAnalyzers: readonly Analyzer[],
  analyzersFor: (languages: Languages) => readonly Analyzer[],
): Highlighter {
  const wanted = terms.map((t) => ({
    tokens: tokensOf(t.words.join(' ')).map((x) => x.key),
    prefix: t.prefix,
    stems: t.phrase ? new Set<string>() : new Set(queryAnalyzers.flatMap((a) => a.analyzeQuery(t.words[0])).map(key)),
  }));

  const hits = (text: string, analyzers: readonly Analyzer[]): Hit[] => {
    const out: Hit[] = [];
    if (!wanted.length || !text) return out;
    const tokens = tokensOf(text);
    // Exact: the term's tokens in order, the last one as a prefix while it's being typed.
    for (const [term, w] of wanted.entries()) {
      const n = w.tokens.length;
      if (!n) continue;
      for (let i = 0; i + n <= tokens.length; i++) {
        let ok = true;
        for (let j = 0; ok && j < n; j++) {
          const have = (tokens[i + j] as Token).key;
          const want = w.tokens[j] as string;
          ok = w.prefix && j === n - 1 ? have.startsWith(want) : have === want;
        }
        if (ok) out.push({ start: (tokens[i] as Token).start, end: (tokens[i + n - 1] as Token).end, term });
      }
    }
    // Stems: each word's stems as analyzeText indexed them, in the row's languages.
    if (wanted.some((w) => w.stems.size)) {
      for (const m of text.matchAll(WORDS)) {
        const stems = analyzers.flatMap((a) => a.analyzeText(m[0]).split(' ')).map(key);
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
    snippet: (text, options = {}, languages) => {
      const { length = 200, ellipsis = '…' } = options;
      if (!Number.isInteger(length) || length < 1) throw new RangeError(`length must be a positive integer, got ${length}`);
      const s = asText(text);
      const found = hits(s, rowAnalyzers(languages)).sort((a, b) => a.start - b.start);
      const merged = merge(found);
      if (s.length <= length) return toPieces(s, merged, 0, s.length);
      // The window with the most different terms, then the most hits; it starts a little before
      // its first hit, so the hit has some context.
      let from = 0;
      let bestTerms = -1;
      let bestHits = -1;
      for (const [i, h] of found.entries()) {
        const start = Math.max(0, Math.min(h.start - Math.floor(length / 4), s.length - length));
        const inside = found.slice(i).filter((x) => x.end <= start + length);
        const terms = new Set(inside.map((x) => x.term)).size;
        if (terms > bestTerms || (terms === bestTerms && inside.length > bestHits)) {
          [bestTerms, bestHits, from] = [terms, inside.length, start];
        }
      }
      let to = from + length;
      // Cut at word boundaries: a word cut at either end is left out, unless that would leave
      // less than half the window (text without spaces, such as Chinese, has very long words).
      const words = [...s.matchAll(WORDS)].map((m) => [m.index, m.index + m[0].length] as const);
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

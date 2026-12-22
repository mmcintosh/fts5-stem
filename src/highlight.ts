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

/** FTS5's tokens under TOKENIZER: runs of letters, numbers, private use characters and marks. */
const TOKENS = /[\p{L}\p{N}\p{Co}\p{M}]+/gu;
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

export const tokensOf = (text: string): Token[] =>
  [...text.matchAll(TOKENS)].map((m) => ({ start: m.index, end: m.index + m[0].length, key: key(m[0]) }));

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
 * numbers, private use characters and combining marks), each folded as FTS5 stores it, with its
 * place in the text. For text as stored (NFC). This is what the PostgreSQL and MySQL tables index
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

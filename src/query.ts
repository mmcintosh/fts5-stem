import type { TextInput } from './analyzer';
import { WORDS } from './normalize';

/** One thing to look for: a word, or a quoted phrase. */
export interface QueryTerm {
  /** The term's words, in NFC: one word, or a quoted phrase's words in order. */
  readonly words: readonly string[];
  /**
   * A quoted phrase (or an excluded word joined by hyphens, such as `-e-mail`): these words in this
   * order, ignoring case and accents, without stems. A single quoted word also turns stems off.
   */
  readonly phrase: boolean;
  /** The last word is a prefix (the person is still typing it). See {@link ParseOptions.prefix}. */
  readonly prefix: boolean;
}

/** What a search box query asks for. */
export interface ParsedQuery {
  /**
   * The terms a row must match. A row matches a group if it matches any of the group's terms
   * (`a OR b`); it must match every group, or with `mode: 'any'` at least one.
   */
  readonly groups: readonly (readonly QueryTerm[])[];
  /** The terms a row must not match (`-word`, `-"a phrase"`). */
  readonly excluded: readonly QueryTerm[];
}

/** How {@link parseQuery} reads a query. */
export interface ParseOptions {
  /**
   * `web` (the default) reads what people type into search boxes, as PostgreSQL's
   * websearch_to_tsquery does: `"quoted phrases"` (straight, typographic or fullwidth quotes, or
   * guillemets), `-excluded` words and phrases (also with − or －), and `OR` (in capitals) between
   * words. `words` treats every word as a plain word and ignores the rest.
   */
  syntax?: 'web' | 'words';
  /**
   * Treat the last word as a prefix while it's being typed, for search-as-you-type: `noc` finds
   * noche and nocturno. Only when nothing follows the word (a space or punctuation after it means
   * it's finished), and only from {@link ParseOptions.minPrefixLength} characters. Default false.
   */
  prefix?: boolean;
  /**
   * The shortest prefix searched as one; a shorter last word is searched as a whole word. Default 3.
   * Counted after any apostrophe or joiner, where FTS5 splits the word: `l'av` is 2 characters.
   * Short prefixes match a large part of a big table: on a million Wikipedia passages, ranking the
   * matches for a 3-letter prefix took 50 to 220 ms, for 2 letters 1 to 1.6 s, for 1 letter up to
   * 5 s, and on D1 every row read is billed.
   */
  minPrefixLength?: number;
  /**
   * At most this many words are used, counting phrases' words; the rest are ignored. A phrase that
   * would be cut short keeps its first words, but an excluded phrase is left out. Default 32.
   */
  maxWords?: number;
  /** Input beyond this many characters is ignored. Default 1000. */
  maxLength?: number;
}

/** A word that FTS5 will turn into at least one token: it has a letter or a number. */
const HAS_TOKEN = /[\p{L}\p{N}]/u;
const SPACE = /\s/u;
/** Quote marks that open or close a phrase: straight, typographic (as phones type them), fullwidth, guillemets. */
const QUOTES = new Set('"“”„‟＂«»');
/** Minus signs that exclude a word: ASCII, the Unicode minus, fullwidth (as CJK keyboards type it). */
const MINUS = new Set('-−－');
/** What FTS5 splits a word at, inside the words WORDS finds: apostrophes, joiners, soft hyphen. */
const NOT_TOKEN = /[^\p{L}\p{N}\p{M}]/u;

export interface Item {
  kind: 'term' | 'or';
  words: string[];
  phrase: boolean;
  negated: boolean;
  /** Its last word ends the input, with nothing after it (not even a closing quote). */
  open: boolean;
  /** A plain word's start and end in the input. */
  at?: readonly [number, number];
}

const wordsIn = (text: string, offset: number, end: number) => {
  const out: { word: string; last: boolean; at: readonly [number, number] }[] = [];
  for (const m of text.matchAll(WORDS)) {
    if (!HAS_TOKEN.test(m[0])) continue;
    const at = [offset + m.index, offset + m.index + m[0].length] as const;
    out.push({ word: m[0].normalize('NFC'), last: at[1] === end, at });
  }
  return out;
};

/** Splits the input into terms and OR markers, in order. */
export function scan(text: string, syntax: 'web' | 'words'): Item[] {
  const items: Item[] = [];
  const end = text.length;
  const plain = (s: string, offset: number) => {
    for (const { word, last, at } of wordsIn(s, offset, end)) {
      items.push({ kind: 'term', words: [word], phrase: false, negated: false, open: last, at });
    }
  };
  if (syntax === 'words') {
    plain(text, 0);
    return items;
  }
  let i = 0;
  while (i < end) {
    if (SPACE.test(text[i] as string)) {
      i++;
      continue;
    }
    // A minus before a word or a quote, at the start of a chunk, excludes it.
    let negated = false;
    if (MINUS.has(text[i] as string)) {
      if (i + 1 >= end || SPACE.test(text[i + 1] as string)) {
        i++;
        continue;
      }
      negated = true;
      i++;
    }
    if (QUOTES.has(text[i] as string)) {
      let close = i + 1;
      while (close < end && !QUOTES.has(text[close] as string)) close++;
      if (close === end) close = -1;
      const body = text.slice(i + 1, close < 0 ? end : close);
      const found = wordsIn(body, i + 1, end);
      if (found.length) {
        items.push({ kind: 'term', words: found.map((w) => w.word), phrase: true, negated, open: close < 0 && found.at(-1)?.last === true });
      }
      i = close < 0 ? end : close + 1;
      continue;
    }
    let j = i;
    while (j < end && !QUOTES.has(text[j] as string) && !SPACE.test(text[j] as string)) j++;
    const chunk = text.slice(i, j);
    if (!negated && chunk === 'OR') {
      items.push({ kind: 'or', words: [], phrase: false, negated: false, open: false });
    } else if (negated) {
      const found = wordsIn(chunk, i, end);
      if (found.length) items.push({ kind: 'term', words: found.map((w) => w.word), phrase: found.length > 1, negated, open: false });
    } else {
      plain(chunk, i);
    }
    i = j;
  }
  return items;
}

/**
 * Reads a search box query into the terms it asks for, before any language's analysis: what
 * {@link SearchTable.match} starts from. Use it to show or log how a query was read, or to build a
 * query for another engine. Never throws on a string; null and undefined give no terms.
 */
export function parseQuery(query: TextInput, options: ParseOptions = {}): ParsedQuery {
  const { syntax = 'web', prefix = false, minPrefixLength = 3, maxWords = 32, maxLength = 1000 } = options;
  if (query === null || query === undefined) return { groups: [], excluded: [] };
  if (typeof query !== 'string') throw new TypeError(`Expected a string, got ${typeof query}`);
  if (!Number.isInteger(minPrefixLength) || minPrefixLength < 1) {
    throw new RangeError(`minPrefixLength must be a positive integer, got ${minPrefixLength}`);
  }
  for (const [name, value] of [['maxWords', maxWords], ['maxLength', maxLength]] as const) {
    if (!Number.isInteger(value) || value < 0) throw new RangeError(`${name} must be an integer of 0 or more, got ${value}`);
  }
  // Input cut short at maxLength may end inside a word, which is no reason to treat it as a prefix.
  const truncated = query.length > maxLength;
  const items = scan(query.slice(0, maxLength), syntax);

  const groups: QueryTerm[][] = [];
  const excluded: QueryTerm[] = [];
  let budget = maxWords;
  // OR joins the terms on either side of it: it needs a word or phrase just before it, not an
  // exclusion, and one after it. Anywhere else it's ignored.
  let afterTerm = false;
  let or = false;
  for (const item of items) {
    if (budget <= 0) break;
    if (item.kind === 'or') {
      or ||= afterTerm;
      afterTerm = false;
      continue;
    }
    // An excluded phrase cut short would exclude more than was asked: leave it out instead.
    if (item.negated && item.words.length > budget) break;
    const words = item.words.slice(0, budget);
    budget -= words.length;
    // FTS5 searches the part of the last word after any apostrophe or joiner as the prefix (l'a is
    // l, then a*), so that part is what must be long enough.
    const typed = (words.at(-1) as string).split(NOT_TOKEN).at(-1) as string;
    const isPrefix =
      prefix && item.open && !item.negated && !truncated && words.length === item.words.length && [...typed].length >= minPrefixLength;
    const term: QueryTerm = { words, phrase: item.phrase, prefix: isPrefix };
    if (item.negated) {
      excluded.push(term);
      or = false;
      afterTerm = false;
      continue;
    }
    const previous = groups.at(-1);
    if (or && previous) previous.push(term);
    else groups.push([term]);
    or = false;
    afterTerm = true;
  }
  return { groups, excluded };
}

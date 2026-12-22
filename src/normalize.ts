/** Characters that may join two parts of one word: apostrophes, zero-width joiners, soft hyphen. */
const JOINERS = "'’ʼ‘`´＇‌‍­";

const WORD_SOURCE = `[\\p{L}\\p{N}\\p{M}]+(?:[${JOINERS}][\\p{L}\\p{N}\\p{M}]+)*`;

/**
 * A word: letters, numbers and combining marks, joined by single apostrophes (of any common
 * kind), zero-width joiners or soft hyphens. Combining marks belong to the word: Devanagari,
 * Tamil and Thai vowel signs are marks, and splitting at them breaks words into pieces.
 *
 * Not global, so it holds no state between calls. For matchAll, use `new RegExp(WORD_PATTERN, 'gu')`.
 */
export const WORD_PATTERN: RegExp = new RegExp(WORD_SOURCE, 'u');

/** A letter of a script written without spaces between words. */
export const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

/** The global version, for matchAll. matchAll copies it, so sharing it is safe. */
export const WORDS = new RegExp(WORD_SOURCE, 'gu');

/**
 * Words longer than this many characters are skipped: they are not language (base64, hashes,
 * runaway strings), and stemming very long input is slow.
 */
export const MAX_WORD_LENGTH = 255;

/** Apostrophe variants: right and left single quotes, the modifier letter, grave, acute, fullwidth. */
const APOSTROPHE_VARIANTS = /[’ʼ‘`´＇]/g;

/** Characters FTS5's unicode61 tokenizer splits at, removed from stems so each stem is one token. */
const NOT_ONE_TOKEN = /['‌‍]/g;

/**
 * Puts one word into the form the stemmers expect: NFC (upstream's vocabularies are all NFC, and
 * NFD text from macOS and some editors would otherwise stem differently), soft hyphens removed,
 * and every apostrophe variant written as '. Persian's zero-width non-joiner is kept: Snowball's
 * Persian stemmer expects whole words.
 */
export function prepareWord(word: string): string {
  return word.normalize('NFC').replace(/­/g, '').replace(APOSTROPHE_VARIANTS, "'");
}

/** Removes what would split a stem into several FTS5 tokens. */
export function cleanStem(stem: string): string {
  return stem.replace(NOT_ONE_TOKEN, '');
}

/** The combining marks FTS5's unicode61 tokenizer removes with remove_diacritics 2, measured in test/fold.test.ts. */
const FTS5_DIACRITICS = /[̀-̄̆-̛̣̌̏̑-̨̭̮̰̱]/g;
/** Latin letters with accents that FTS5's folding table leaves as they are. */
const FTS5_KEEPS = new Set('ǠǡǢǣǮǯǼǽǾǿ');

/**
 * Removes accents as FTS5's unicode61 tokenizer does with remove_diacritics 2, for NFC text: it
 * folds precomposed Latin letters (café becomes cafe) but not Cyrillic or Greek ones (й, ё and
 * ά stay), and it removes a fixed set of combining marks after any letter.
 */
export function foldDiacritics(text: string): string {
  return removeDiacritics(text.normalize('NFC'));
}

/** foldDiacritics without the NFC step, which could join a letter and a mark that FTS5 keeps apart. */
const removeDiacritics = (text: string) =>
  text
    .replace(/\p{Script=Latin}/gu, (ch) =>
      FTS5_KEEPS.has(ch) ? ch : ch === 'ẛ' ? 's' : ch.normalize('NFD').replace(FTS5_DIACRITICS, ''),
    )
    .replace(FTS5_DIACRITICS, '');

/**
 * Letters FTS5's unicode61 tokenizer folds into others and JavaScript's toLowerCase leaves: Greek
 * final sigma, micro sign, long s, the Greek symbol forms and the iota subscript. Measured in
 * test/fold.test.ts.
 */
const FTS5_FOLDS: Readonly<Record<string, string>> = {
  µ: 'μ', ſ: 's', '\u0345': 'ι', ς: 'σ', ϐ: 'β', ϑ: 'θ', ϕ: 'φ', ϖ: 'π', ϰ: 'κ', ϱ: 'ρ', ϵ: 'ε',
};
const FTS5_FOLDED = /[µſςϐϑϕϖϰϱϵ]|\u0345/g;
/**
 * The capitals FTS5 lowercases: those of Unicode 6.1, the version of its tables. Each entry is a
 * code point in base 36, then "-" and the run length less one for consecutive code points, or "+"
 * for every other one. A capital added to Unicode since is left as it is, as FTS5 leaves it, on any
 * runtime. Derived from JavaScript's toLowerCase, less the capitals FTS5 leaves; test/fold.test.ts
 * checks it against SQLite for every code point.
 */
const FTS5_CASED_LIST =
  '1t-p 5c-m 60-6 74+1i 8p+e 96+1a ah+4 ap-1 as+2 av+2 ay-1 b2-3 b7-1 ba-2 bg-1 bj-1 bm+4 br+2 bw+2 bz+2 c2-1 c5+2 c8 cc ck-1 cn-1 cq-1 ct+e da+g dt-1 dw+2 dz-1 e2+1k fu-1 fx-1 g1+2 g4-2 g8+6 og+2 om p2+2 p5-1 p8+2 pb+2 pe-f pv-8 r3 rc+m s4 s7+2 sa sd-1e v4+w wa+1i xt+c y8+2e 10x-11 3a8-11 3bb 3bh 5xc+44 61q+2o 64o-7 654-5 65k-7 660-7 66g-5 66x+6 67c-7 688-7 68o-7 694-7 69k-4 6a0-4 6ag-3 6aw-4 6bc-4 6jq 6ju-1 6k2 6lc-f 6mb 792-p 8ow-1a 8rk+2 8rn-1 8rr+6 8ry-2 8s2 8s5 8se-2 8si+2o 8vf+2 8vm wu8+18 ww0+m x0i+c x0y+1o x2x+4 x32+8 x3f+2 x3k+2 x40+a 1ee9-p 1fcw-13';
const ASCII = /^\p{ASCII}*$/u;
let fts5Cased: Set<number> | undefined;
const lowersInFts5 = (cp: number) => {
  if (!fts5Cased) {
    fts5Cased = new Set();
    for (const entry of FTS5_CASED_LIST.split(' ')) {
      const [, from, sign, run] = /^([0-9a-z]+)(?:([+-])([0-9a-z]+))?$/.exec(entry) as RegExpExecArray;
      const first = Number.parseInt(from as string, 36);
      const last = first + (run ? Number.parseInt(run, 36) : 0);
      for (let c = first; c <= last; c += sign === '+' ? 2 : 1) fts5Cased.add(c);
    }
  }
  return fts5Cased.has(cp);
};

/**
 * A token as FTS5's unicode61 tokenizer stores it under {@link TOKENIZER}: lowercased as FTS5
 * lowercases, with the letters it folds folded, and accents removed as {@link foldDiacritics}
 * removes them. Two tokens FTS5 treats as the same give the same string here. For one token, as
 * {@link tokenize} finds them; checked against SQLite for every code point, and for the Latin and
 * Greek letters up to U+03FF followed by each mark from U+0300 to U+036F. The same on every runtime, whatever its Unicode version.
 */
export function foldToken(token: string): string {
  // NFC first, as the text is stored, and only then: FTS5 folds one code point at a time, so a
  // letter lowercased or folded next to a mark (Ϊ́ to ΐ) must not be joined into another (ΐ).
  const nfc = token.normalize('NFC');
  let lower = '';
  if (ASCII.test(nfc)) lower = nfc.toLowerCase();
  else for (const ch of nfc) lower += lowersInFts5(ch.codePointAt(0) as number) ? ch.toLowerCase() : ch;
  return removeDiacritics(lower.replace(FTS5_FOLDED, (ch) => FTS5_FOLDS[ch] as string));
}

/**
 * Persian and Urdu letters that stand for Arabic ones (Farsi yeh, yeh barree, keheh, heh goal),
 * and alef maksura, mapped to the Arabic letters before the Arabic stemmer runs, as Lucene's
 * ArabicNormalizer does. Snowball's Arabic stemmer doesn't unify them, so على and علي, or a word
 * typed on a Persian keyboard, would stem differently. Alef forms, teh marbuta, harakat and
 * tatweel are left to the stemmer, which handles them itself.
 */
export function normalizeArabicLetters(text: string): string {
  return text
    .replace(/[یےى]/g, 'ي')
    .replace(/ک/g, 'ك')
    .replace(/[ہۃ]/g, 'ه');
}

/**
 * Removes the nukta and zero-width joiners in Indic scripts. The same Hindi or Nepali word is
 * written with and without the nukta (क़लम and कलम), and Snowball's Hindi and Nepali stemmers
 * don't unify them. NFD first, so precomposed letters (U+0958 to U+095F) lose it too.
 */
export function normalizeIndic(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[़়਼઼଼಼]/g, '')
    .replace(/[‌‍]/g, '')
    .normalize('NFC');
}

/** Articles and clitics joined by an apostrophe (l'avion, dell'arte), removed before stemming. */
export const ELISION: Readonly<Record<string, RegExp>> = {
  fr: /^(?:l|d|j|t|s|m|n|c|qu|jusqu|lorsqu|puisqu|quoiqu)'/,
  it: /^(?:l|un|d|dell|all|dall|nell|sull|coll|pell|c|s|quest|quell)'/,
  ca: /^(?:l|d|m|n|s|t)'/,
};

/** Per-language normalization of each word before stemming. */
export const PRE_NORMALIZE: Readonly<Record<string, (word: string) => string>> = {
  ar: normalizeArabicLetters,
  hi: normalizeIndic,
  ne: normalizeIndic,
};

/**
 * A word as match() compares it with a stop word list, applied to both: FTS5's case and accent
 * folding, no nukta or zero-width joiners, and the Persian yeh and keheh as the Arabic letters
 * (Lucene's Persian list, which the package ships, is written with them). Alef maksura is left as
 * it is, so the name علي is not taken for the stop word على.
 */
export function stopWordKey(word: string): string {
  return normalizeIndic(foldDiacritics(word.toLowerCase())).replace(/ی/g, 'ي').replace(/ک/g, 'ك');
}

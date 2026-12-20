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
  return text
    .normalize('NFC')
    .replace(/\p{Script=Latin}/gu, (ch) =>
      FTS5_KEEPS.has(ch) ? ch : ch === 'ẛ' ? 's' : ch.normalize('NFD').replace(FTS5_DIACRITICS, ''),
    )
    .replace(FTS5_DIACRITICS, '');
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

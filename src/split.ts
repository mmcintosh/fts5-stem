import type { Language, Splitter, SplitWord, Stemmer } from './language';
import { WORDS } from './normalize';

/** Letters of scripts written without spaces, and the marks that follow them. */
const NO_SPACES =
  '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\u30FC\\uFF70\\uFF9E\\uFF9F\\u3099\\u309A\\uFE00-\\uFE0F\\u{E0100}-\\u{E01EF}';
/** A stretch in one of those scripts, or a stretch of anything else: "AC米兰" is AC and 米兰. */
const STRETCHES = new RegExp(`[${NO_SPACES}]+|[^${NO_SPACES}]+`, 'gu');
const IS_NO_SPACES = new RegExp(`^[${NO_SPACES}]`, 'u');
const HAS_TOKEN = /[\p{L}\p{N}]/u;
/** A letter with its marks, so a normalized stretch can be traced back to the original. */
const LETTER = /[^\p{M}ﾞﾟ][\p{M}ﾞﾟ]*(?:(?<=ํ[่-๋]?)า)?|[\p{M}ﾞﾟ]+/gu;
const VARIATION_SELECTORS = /[︀-️\u{E0100}-\u{E01EF}]/gu;

const NOT_TOKEN = /[^\p{L}\p{N}\p{M}\p{Co}]/u;
/** NFKC, but not for letters and numbers it would add punctuation or spaces to (⒈ ½ ﷺ): FTS5 would split them. */
const compatible = (text: string) => {
  const whole = text.normalize('NFKC');
  if (!NOT_TOKEN.test(whole)) return whole;
  return [...text]
    .map((ch) => {
      const n = ch.normalize('NFKC');
      return NOT_TOKEN.test(n) ? ch : n;
    })
    .join('')
    .normalize('NFC');
};

/**
 * One form for each way of writing a letter: NFKC (halfwidth ｶﾞ and fullwidth Ａ are ガ and A) and
 * no variation selectors. NFKC also takes the Thai vowel ำ apart, and the splitters' dictionaries
 * don't know words written that way, so it is put back together.
 */
const normalize = (text: string) =>
  compatible(text)
    .replace(VARIATION_SELECTORS, '')
    .replace(/ํ([่-๋]?)า/g, '$1ำ');


const makeSplitter = (code: string): Splitter => {
  if (typeof Intl === 'undefined' || !Intl.Segmenter) {
    throw new Error(`Splitting "${code}" text into words needs Intl.Segmenter, which this runtime doesn't have`);
  }
  const segmenter = new Intl.Segmenter(code, { granularity: 'word' });

  /** The words of one stretch, which starts at `offset` in the text. */
  const split = function* (stretch: string, offset: number): Generator<SplitWord> {
    const text = normalize(stretch);
    if (text === stretch) {
      for (const { segment, index } of segmenter.segment(text)) {
        yield { word: segment, start: offset + index, end: offset + index + segment.length };
      }
      return;
    }
    // Normalized letter by letter, keeping each unit's place in the original.
    let normalized = '';
    const starts: number[] = [];
    const ends: number[] = [];
    for (const { 0: letter, index } of stretch.matchAll(LETTER)) {
      const n = normalize(letter);
      for (let i = 0; i < n.length; i++) {
        starts.push(offset + index);
        ends.push(offset + index + letter.length);
      }
      normalized += n;
    }
    for (const { segment, index } of segmenter.segment(normalized)) {
      yield { word: segment, start: starts[index] as number, end: ends[index + segment.length - 1] as number };
    }
  };

  return (text) => {
    const out: SplitWord[] = [];
    for (const word of text.matchAll(WORDS)) {
      for (const { 0: stretch, index } of word[0].matchAll(STRETCHES)) {
        const start = word.index + index;
        // Only whole stretches of one of these scripts are split: engines disagree on dots and the like.
        const found = IS_NO_SPACES.test(stretch) ? split(stretch, start) : [{ word: stretch, start, end: start + stretch.length }];
        for (const w of found) if (HAS_TOKEN.test(w.word)) out.push(w);
      }
    }
    return out;
  };
};

/** There is nothing to stem in these languages: a word is its own stem, in its normalized form. */
const keep: Stemmer = { stemWord: normalize };

/** A language written without spaces, split into words by the runtime's own Intl.Segmenter. */
export const splitLanguage = (code: string, name: string, outputVersion: number): Language => ({
  code,
  name,
  algorithm: 'Intl.Segmenter',
  outputVersion,
  createStemmer: () => keep,
  createSplitter: () => makeSplitter(code),
});

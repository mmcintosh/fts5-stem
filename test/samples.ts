// The fixture words and their expected stems, keyed by algorithm: upstream Snowball's (written by
// tools/vendor-snowball.sh) and the ported stemmers' upstream references (tools/vendor-ported.mjs).
// The ported stemmers' fixture has real words (from upstream's tests) and random ones (made to reach
// every rule, in both cases and mixed with other scripts and digits).
import { readFileSync } from 'node:fs';

type Pairs = [string, string][];
const read = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

export const snowballSample: Record<string, Pairs> = read('snowball-sample.json');
export const portedSample: Record<string, { words: Pairs; fuzz: Pairs }> = read('ported-sample.json');
/** The languages with no stemmer (tools/exact-sample.mjs): each word with its lowercase form, keyed by code. */
export const exactSample: Record<string, Pairs> = read('exact-sample.json');

/** The key of a language's fixture words: its algorithm, or its code for a language with no stemmer. */
export const sampleKey = (language: { code: string; algorithm: string }) => (language.algorithm === 'none' ? language.code : language.algorithm);

/** Every fixture word, real and random. */
export const sample: Record<string, Pairs> = {
  ...snowballSample,
  ...exactSample,
  ...Object.fromEntries(Object.entries(portedSample).map(([key, { words, fuzz }]) => [key, [...words, ...fuzz]])),
};

/** Only real words: what the analyzer must pass to the stemmer unchanged. */
export const realWords: Record<string, Pairs> = {
  ...snowballSample,
  ...exactSample,
  ...Object.fromEntries(Object.entries(portedSample).map(([key, { words }]) => [key, words])),
};

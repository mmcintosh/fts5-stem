// A fingerprint of the analyzer's output for every language, over the fixture words (sentences, for
// languages written without spaces) and their NFD forms. Each runtime brings its own Unicode data
// (normalization, locale casing, regular expressions), so the fingerprints must be identical
// everywhere. The package comes in as arguments: the built one (hashes.mjs) or the one from JSR (jsr.mjs).
import snowball from '../fixtures/snowball-sample.json' with { type: 'json' };
import ported from '../fixtures/ported-sample.json' with { type: 'json' };
import unspaced from '../fixtures/unspaced-sample.json' with { type: 'json' };
import exact from '../fixtures/exact-sample.json' with { type: 'json' };

/** Each stemmer's fixture words: Snowball's, and the ported stemmers' real and random words; by code, the languages with no stemmer's. */
const sample = { ...snowball, ...exact };
for (const [key, { words, fuzz }] of Object.entries(ported)) sample[key] = [...words, ...fuzz];

/** FNV-1a, 32 bits: no crypto API needed, so it runs the same in every runtime. */
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function fingerprints(createAnalyzer, languages) {
  const out = {};
  for (const language of languages) {
    const analyzer = createAnalyzer(language);
    const words = unspaced[language.code] ?? sample[language.algorithm === 'none' ? language.code : language.algorithm].map(([word]) => word);
    out[language.code] = fnv1a(words.flatMap((w) => [analyzer.analyzeText(w), analyzer.analyzeText(w.normalize('NFD'))]).join('\n'));
  }
  return out;
}

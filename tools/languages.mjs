// The language table. tools/gen-languages.mjs writes src/languages/*.ts and src/all.ts from it.
// code: the BCP 47 primary language subtag, also the tag on every stem.
// algorithm: the Snowball stemmer, or for a stemmer ported from elsewhere (src/ported/), its source and
// name. Languages without one are written without spaces between words, and src/split.ts splits
// them with Intl.Segmenter, unless they're marked exact.
// exact: a language with no stemmer (src/exact.ts), whose words are searched as they are written.
// ported: the file in src/ported/ (without .js); source: what it was ported from.
// aliases: other subtags that select the same stemmer (their stems share the code's tag). Croatian
// and Bosnian use the Serbian stemmer, which is based on a Croatian one, and Malay the Indonesian
// one; bench/stemmers measures both.
// version: the language's outputVersion, 1 when it isn't given. Raise it whenever the language's stems
// change, and ANALYZER_VERSION (src/analyzer.ts) with it: test/golden.test.ts asks for both.
export const LANGUAGES = [
  { code: 'af', name: 'Afrikaans', exact: true },
  { code: 'sq', name: 'Albanian', algorithm: 'lucene-albanian', ported: 'albanian', source: "Apache Lucene's AlbanianLightStemmer" },
  { code: 'ar', name: 'Arabic', algorithm: 'arabic' },
  { code: 'hy', name: 'Armenian', algorithm: 'armenian' },
  { code: 'az', name: 'Azerbaijani', exact: true },
  { code: 'eu', name: 'Basque', algorithm: 'basque' },
  { code: 'be', name: 'Belarusian', exact: true },
  { code: 'bn', name: 'Bengali', algorithm: 'lucene-bengali', ported: 'bengali', source: "Apache Lucene's BengaliStemmer" },
  { code: 'bg', name: 'Bulgarian', algorithm: 'lucene-bulgarian', ported: 'bulgarian', source: "Apache Lucene's BulgarianStemmer" },
  { code: 'ca', name: 'Catalan', algorithm: 'catalan' },
  { code: 'zh', name: 'Chinese' },
  { code: 'cs', name: 'Czech', algorithm: 'czech' },
  { code: 'da', name: 'Danish', algorithm: 'danish' },
  { code: 'nl', name: 'Dutch', algorithm: 'dutch' },
  { code: 'en', name: 'English', algorithm: 'english' },
  { code: 'eo', name: 'Esperanto', algorithm: 'esperanto' },
  { code: 'et', name: 'Estonian', algorithm: 'estonian' },
  { code: 'fi', name: 'Finnish', algorithm: 'finnish' },
  { code: 'fr', name: 'French', algorithm: 'french' },
  { code: 'gl', name: 'Galician', algorithm: 'lucene-galician', ported: 'galician', source: "Apache Lucene's GalicianStemmer" },
  { code: 'ka', name: 'Georgian', exact: true },
  { code: 'de', name: 'German', algorithm: 'german' },
  { code: 'el', name: 'Greek', algorithm: 'greek' },
  { code: 'hi', name: 'Hindi', algorithm: 'hindi' },
  { code: 'hu', name: 'Hungarian', algorithm: 'hungarian' },
  { code: 'is', name: 'Icelandic', exact: true },
  { code: 'id', name: 'Indonesian', algorithm: 'indonesian', aliases: ['ms'] },
  { code: 'ga', name: 'Irish', algorithm: 'irish' },
  { code: 'it', name: 'Italian', algorithm: 'italian' },
  { code: 'ja', name: 'Japanese' },
  { code: 'kk', name: 'Kazakh', exact: true },
  { code: 'lv', name: 'Latvian', algorithm: 'lucene-latvian', ported: 'latvian', source: "Apache Lucene's LatvianStemmer" },
  { code: 'lt', name: 'Lithuanian', algorithm: 'lithuanian' },
  { code: 'lb', name: 'Luxembourgish', exact: true },
  { code: 'mk', name: 'Macedonian', exact: true },
  { code: 'mt', name: 'Maltese', exact: true },
  { code: 'ne', name: 'Nepali', algorithm: 'nepali' },
  { code: 'no', name: 'Norwegian', algorithm: 'norwegian', aliases: ['nb', 'nn'] },
  { code: 'fa', name: 'Persian', algorithm: 'persian' },
  { code: 'pl', name: 'Polish', algorithm: 'polish' },
  { code: 'pt', name: 'Portuguese', algorithm: 'portuguese' },
  { code: 'ro', name: 'Romanian', algorithm: 'romanian' },
  { code: 'ru', name: 'Russian', algorithm: 'russian' },
  { code: 'sr', name: 'Serbian', algorithm: 'serbian', aliases: ['hr', 'bs'] },
  { code: 'st', name: 'Sesotho', algorithm: 'sesotho' },
  { code: 'sk', name: 'Slovak', algorithm: 'wikimedia-slovak', ported: 'slovak', source: "Wikimedia's SlovakStemmer" },
  { code: 'sl', name: 'Slovenian', algorithm: 'orama-slovenian', ported: 'slovenian', source: "Orama's Slovenian stemmer" },
  { code: 'es', name: 'Spanish', algorithm: 'spanish' },
  { code: 'sw', name: 'Swahili', exact: true },
  { code: 'sv', name: 'Swedish', algorithm: 'swedish' },
  { code: 'tl', name: 'Tagalog', exact: true },
  { code: 'ta', name: 'Tamil', algorithm: 'tamil' },
  { code: 'te', name: 'Telugu', algorithm: 'lucene-telugu', ported: 'telugu', source: "Apache Lucene's TeluguStemmer" },
  { code: 'th', name: 'Thai' },
  { code: 'tr', name: 'Turkish', algorithm: 'turkish' },
  { code: 'uk', name: 'Ukrainian', algorithm: 'ukrainian' },
  { code: 'cy', name: 'Welsh', exact: true },
  { code: 'yi', name: 'Yiddish', algorithm: 'yiddish' },
];

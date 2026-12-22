// Writes test/fixtures/exact-sample.json: real words in each language that has no stemmer
// (tools/languages.mjs, exact), for the tests every language runs. The words are the language's
// month, weekday, country and language names from Unicode CLDR, as the runtime's Intl has them
// (Unicode License v3), split into words as the analyzer splits them, in the form the stemmer gets
// them: normalized as the analyzer does (prepareWord: NFC, apostrophes) and lowercased for the
// language. Each is paired with its stem, which is the word itself.
//
//   pnpm build && node tools/exact-sample.mjs
//
// Run it again after adding a language. The words depend on the runtime's CLDR version, so there's
// no --check: the fixture is what the tests read, not something to keep in step with Node.
import { writeFileSync } from 'node:fs';
import { prepareWord, WORD_PATTERN } from '../dist/internals.js';
import { LANGUAGES } from './languages.mjs';

const REGIONS = 'AF AL DZ AR AM AU AT AZ BE BR BG CA CL CN CO HR CU CZ DK EG EE ET FI FR GE DE GH GR HU IS IN ID IR IQ IE IL IT JP KZ KE LV LT LU MK MT MX MA NL NZ NG NO PK PE PH PL PT RO RU RS SK SI ZA KR ES SE CH TZ TH TR UA GB US VN'.split(' ');
const LANGS = 'af ar az be bg bs ca cs cy da de el en es et eu fa fi fr ga gl he hi hr hu hy id is it ja ka kk ko lb lt lv mk ms mt nl no pl pt ro ru sk sl sq sr sv sw ta th tl tr uk vi zh'.split(' ');
const words = new RegExp(WORD_PATTERN.source, 'gu');

const out = {};
for (const { code, exact } of LANGUAGES) {
  if (!exact) continue;
  const month = new Intl.DateTimeFormat(code, { month: 'long' });
  const weekday = new Intl.DateTimeFormat(code, { weekday: 'long' });
  const region = new Intl.DisplayNames([code], { type: 'region', fallback: 'none' });
  const language = new Intl.DisplayNames([code], { type: 'language', fallback: 'none' });
  const names = [
    ...Array.from({ length: 12 }, (_, i) => month.format(new Date(Date.UTC(2026, i, 15)))),
    ...Array.from({ length: 7 }, (_, i) => weekday.format(new Date(Date.UTC(2026, 0, 4 + i)))),
    ...REGIONS.map((r) => region.of(r)),
    ...LANGS.map((l) => language.of(l)),
  ].filter(Boolean);
  const seen = new Set();
  out[code] = [];
  for (const name of names) {
    for (const [word] of name.normalize('NFC').matchAll(words)) {
      const form = prepareWord(word).toLocaleLowerCase(code);
      if (form.length < 2 || /\d/.test(form) || seen.has(form)) continue;
      seen.add(form);
      out[code].push([form, form]);
    }
  }
  if (out[code].length < 50) throw new Error(`${code}: only ${out[code].length} words`);
}
writeFileSync(new URL('../test/fixtures/exact-sample.json', import.meta.url), `${JSON.stringify(out, null, 1)}\n`);
console.log(Object.entries(out).map(([c, w]) => `${c} ${w.length}`).join(', '));

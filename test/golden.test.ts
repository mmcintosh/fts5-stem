// Ties each language's output to its outputVersion, and every language's to ANALYZER_VERSION. An
// index built with the old stems no longer matches new queries, so a change has to be announced:
// people rebuild the rows in the languages whose outputVersion was raised, and only those.
//
// test/fixtures/analyzer-golden.json records, per language, its outputVersion and two hashes:
// - of analyzeText over the fixture words (sentences, for languages written without spaces; and
//   their NFD forms);
// - of its stemmer's code, without comments. The words are a sample: a change they don't show, in a
//   new Snowball release for example, still changes the code.
//
// `shared` is a hash of the code every language goes through before its stemmer (SHARED below). When
// it changes, raise the version of every language whose stems it changes, all of them if in doubt, and
// record it with SAME_OUTPUT=shared to say that the others' stems stay the same.
//
// After a deliberate change: raise `version` for the languages in tools/languages.mjs (then `pnpm gen`)
// and ANALYZER_VERSION in src/analyzer.ts, and record the hashes with
//   UPDATE_GOLDEN=1 pnpm vitest run test/golden.test.ts
// It refuses while a language that changed has the version recorded for it. If a stemmer's code changed
// and its stems can't have (checked over its whole test vocabulary, not only this sample), say so:
//   UPDATE_GOLDEN=1 SAME_OUTPUT=es,fr pnpm vitest run test/golden.test.ts
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { languages } from '../src/all';
import { OUTPUT_VERSIONS } from '../src/codes';
import { ANALYZER_VERSION, createAnalyzer } from '../src/index';
import { sample, sampleKey } from './samples';

interface Golden {
  version: string;
  outputVersions: Record<string, number>;
  hashes: Record<string, string>;
  code: Record<string, string>;
  shared: string;
}
const goldenFile = new URL('./fixtures/analyzer-golden.json', import.meta.url);
const golden: Golden = JSON.parse(readFileSync(goldenFile, 'utf8'));
const unspaced: Record<string, string[]> = JSON.parse(readFileSync(new URL('./fixtures/unspaced-sample.json', import.meta.url), 'utf8'));
const sha = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** Words for the rules in src/normalize.ts that a language's sample doesn't reach: elided articles, and the nukta. */
const EXTRA: Record<string, string[]> = {
  fr: ["l'école", "d'été", "j'aime", "t'aime", "s'appelle", "m'appelle", "n'est", "c'était", "qu'elles", "jusqu'alors", "lorsqu'ils", "puisqu'elle", "quoiqu'on", "aujourd'hui", 'L’Avion'],
  it: ["l'acqua", "un'amica", "d'estate", "dell'anno", "all'aperto", "dall'alto", "nell'acqua", "sull'albero", "coll'aiuto", "pell'anima", "c'era", "s'intende", "quest'anno", "quell'uomo", 'L’Acqua'],
  ca: ["l'aigua", "d'aigua", "m'agrada", "n'hi", "s'han", "t'estimo", 'L’Aigua'],
  ne: ['क़लम', 'ज़मीन', 'फ़ोन', 'पढ़ाई'],
  hi: ['क़लम', 'ज़मीन', 'फ़ोन', 'पढ़ाई'],
  ar: ['مستشفى', 'إلى', 'أحمد', 'القرآن'],
};

const withoutComments = (text: string) => text.replace(/^\s*(\/\/.*|\/\*(?:(?!\*\/)[\s\S])*\*\/\s*)$/gm, '').replace(/\n+/g, '\n');
/** What every language's words go through before the stemmer. ANALYZER_VERSION is in there, and changes with any language. */
const SHARED = ['analyzer', 'normalize', 'split', 'exact'].map((name) => new URL(`../src/${name}.ts`, import.meta.url));
const sharedCode = () => SHARED.map((url) => withoutComments(readFileSync(url, 'utf8')).replace(/^export const ANALYZER_VERSION.*$/m, '')).join('');

/** The stemmer files a language's entry point imports, and those they import, without comments. */
const stemmerCode = (code: string) => {
  const seen = new Map<string, string>();
  const read = (url: URL) => {
    if (seen.has(url.href)) return;
    const text = readFileSync(url, 'utf8');
    const isStemmer = /\/(snowball|ported)\//.test(url.pathname);
    seen.set(url.href, isStemmer ? withoutComments(text) : '');
    for (const [, path] of text.matchAll(/^import .* from '(\.[^']*\.js)'/gm)) read(new URL(path as string, url));
  };
  read(new URL(`../src/languages/${code}.ts`, import.meta.url));
  return [...seen.values()].join('');
};

const now: Golden = { version: ANALYZER_VERSION, outputVersions: {}, hashes: {}, code: {}, shared: sha(sharedCode()) };
for (const language of languages) {
  const analyzer = createAnalyzer(language);
  const words = unspaced[language.code] ?? (sample[sampleKey(language)] ?? []).map(([word]) => word).concat(EXTRA[language.code] ?? []);
  if (!words.length) throw new Error(`no fixture words for ${language.code}`);
  now.outputVersions[language.code] = analyzer.outputVersion;
  now.hashes[language.code] = sha(words.flatMap((word) => [analyzer.analyzeText(word), analyzer.analyzeText(word.normalize('NFD'))]).join('\n'));
  now.code[language.code] = sha(stemmerCode(language.code));
}

/** What is wrong with going from one record to another: a new language changes no existing index, so it needs nothing. */
const problems = (from: Golden, to: Golden, sameOutput: readonly string[] = []) => {
  const known = Object.keys(to.hashes).filter((code) => from.hashes[code]);
  const raised = known.filter((code) => (to.outputVersions[code] ?? 1) > (from.outputVersions[code] ?? 1));
  const output = known.filter((code) => to.hashes[code] !== from.hashes[code]);
  const code = known.filter((c) => to.code[c] !== from.code[c] && !sameOutput.includes(c));
  return [
    ...known.filter((c) => (to.outputVersions[c] ?? 1) < (from.outputVersions[c] ?? 1)).map((c) => `${c}: outputVersion went down`),
    ...output.filter((c) => !raised.includes(c)).map((c) => `${c}: its stems changed: raise its version in tools/languages.mjs`),
    ...code.filter((c) => !raised.includes(c) && !output.includes(c)).map((c) => `${c}: its stemmer's code changed: raise its version in tools/languages.mjs, or see SAME_OUTPUT`),
    ...(to.shared !== from.shared && !sameOutput.includes('shared') && raised.length < known.length
      ? ['shared: the code every language goes through changed: raise every version in tools/languages.mjs, or see SAME_OUTPUT=shared']
      : []),
    ...(raised.length && to.version === from.version ? [`${raised.join(', ')} raised: change ANALYZER_VERSION too`] : []),
  ];
};

it("a language's stems change only with its outputVersion and ANALYZER_VERSION", () => {
  if (process.env.UPDATE_GOLDEN) {
    const wrong = problems(golden, now, process.env.SAME_OUTPUT?.split(','));
    if (wrong.length) throw new Error(`Not recorded:\n${wrong.join('\n')}`);
    writeFileSync(goldenFile, `${JSON.stringify(now, null, 2)}\n`);
    return;
  }
  expect(problems(golden, now), 'see the top of this file').toEqual([]);
  expect(golden, 'record the change (see the top of this file)').toEqual(now);
});

it('asks for the versions a change needs', () => {
  const change = (part: Partial<Golden>): Golden => ({ ...now, ...part });
  const es = { hashes: { ...now.hashes, es: 'x' }, code: { ...now.code, es: 'x' } };
  const raised = { outputVersions: { ...now.outputVersions, es: 99 } };
  expect(problems(now, now)).toEqual([]);
  expect(problems(now, change(es))).toEqual([expect.stringMatching(/^es: its stems changed/)]);
  expect(problems(now, change({ code: es.code }))).toEqual([expect.stringMatching(/^es: its stemmer's code changed/)]);
  expect(problems(now, change({ code: es.code }), ['es'])).toEqual([]);
  // SAME_OUTPUT can't cover stems that did change.
  expect(problems(now, change(es), ['es'])).toEqual([expect.stringMatching(/^es: its stems changed/)]);
  expect(problems(now, change({ ...es, ...raised }))).toEqual([expect.stringMatching(/ANALYZER_VERSION/)]);
  expect(problems(now, change({ ...es, ...raised, version: 'next' }))).toEqual([]);
  expect(problems(change(raised), now)).toEqual(['es: outputVersion went down']);
  // The code every language goes through: every version, or a word that the rest stay the same.
  const all = Object.fromEntries(Object.keys(now.hashes).map((code) => [code, 99]));
  expect(problems(now, change({ shared: 'x' }))).toEqual([expect.stringMatching(/^shared: /)]);
  expect(problems(now, change({ shared: 'x', ...raised, version: 'next' }))).toEqual([expect.stringMatching(/^shared: /)]);
  expect(problems(now, change({ shared: 'x', ...raised, version: 'next' }), ['shared'])).toEqual([]);
  expect(problems(now, change({ shared: 'x', outputVersions: all, version: 'next' }))).toEqual([]);
  const { es: _, ...without } = now.hashes;
  expect(problems(change({ hashes: without }), change(es))).toEqual([]);
});

it('OUTPUT_VERSIONS lists the languages above 1', () => {
  expect(OUTPUT_VERSIONS).toEqual(Object.fromEntries(Object.entries(now.outputVersions).filter(([, v]) => v > 1)));
});

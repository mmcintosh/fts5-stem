// The stemmers in src/ported/, against their upstream code. tools/vendor-ported.mjs runs upstream
// (Lucene's analyzers, Orama's stemmer) to write test/fixtures/ported-sample.json and checks every
// word of Lucene's Galician and Albanian test vocabularies; this guards later changes without Java.
// test/fixtures/lucene-tests.json holds the single-word assertions of upstream's own unit tests for
// these stemmers (Lucene's, and Wikimedia's for Slovak), with the stems as the tests write them.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { languages } from '../src/all';
import { createAnalyzer } from '../src/index';
import { portedSample } from './samples';

const dir = new URL('../src/ported/', import.meta.url);
type Pairs = [string, string][];
type Parts = { normalize(word: string): string; stem(word: string): string; analyzerNormalize(word: string): string };
const luceneTests: Record<string, { source: string; cases: Pairs; normalizerCases?: Pairs; stemmerCases?: Pairs; analyzerNormalizeCases?: Pairs }> =
  JSON.parse(readFileSync(new URL('./fixtures/lucene-tests.json', import.meta.url), 'utf8'));
const ported = languages.filter((l) => l.algorithm in portedSample);
const load = async (algorithm: string): Promise<{ stem(word: string): string; parts?: Parts }> =>
  import(new URL(`${algorithm.split('-')[1]}.js`, dir).href);

describe('ported stemmers against upstream', () => {
  it('ships exactly the stemmers the fixture verifies, each with a declaration', () => {
    const files = readdirSync(dir);
    const stemmers = files.filter((f) => f.endsWith('.d.ts')).map((f) => f.slice(0, -5)).sort();
    expect(stemmers).toEqual(Object.keys(portedSample).map((k) => k.split('-')[1]).sort());
    expect(files.filter((f) => f.endsWith('.js')).sort()).toEqual([...stemmers, 'indic', 'java-char', 'lucene-core'].map((f) => `${f}.js`).sort());
  });

  for (const [algorithm, { words, fuzz }] of Object.entries(portedSample)) {
    it(`${algorithm} matches upstream on real and random words`, async () => {
      const { stem } = await load(algorithm);
      expect(words.length + fuzz.length).toBeGreaterThanOrEqual(990);
      const wrong = [...words, ...fuzz].filter(([word, want]) => stem(word) !== want);
      expect(wrong.slice(0, 5), `${wrong.length} differ`).toEqual([]);
    });
  }

  for (const [algorithm, tests] of Object.entries(luceneTests)) {
    it(`${algorithm} passes upstream's own tests`, async () => {
      const { stem, parts } = await load(algorithm);
      const checks: [string, Pairs | undefined, ((w: string) => string) | undefined][] = [
        ['whole chain', tests.cases, stem],
        ['normalizer', tests.normalizerCases, parts?.normalize],
        ['stemmer', tests.stemmerCases, parts?.stem],
        ['chain before the stemmer', tests.analyzerNormalizeCases, parts?.analyzerNormalize],
      ];
      expect(tests.cases.length).toBeGreaterThan(0);
      for (const [what, cases, run] of checks) {
        if (!cases) continue;
        expect(run, `${algorithm} exports the ${what}`).toBeDefined();
        const wrong = cases.filter(([input, want]) => run?.(input) !== want);
        expect(wrong.slice(0, 5), `${what}: ${wrong.length} of ${cases.length} differ`).toEqual([]);
      }
    });
  }

  it('ships the Apache licence and the NOTICE next to the code', () => {
    expect(readFileSync(new URL('LICENSE.apache', dir), 'utf8')).toContain('Apache License\n                           Version 2.0, January 2004');
    const notice = readFileSync(new URL('NOTICE', dir), 'utf8');
    expect(notice).toContain('Apache Lucene');
    expect(notice).toContain('Orama');
    expect(notice).toContain('Wikimedia');
    expect(notice).toContain('Copyright (c) 2015 Marek Šuppa');
    expect(notice).toContain('The above copyright notice and this permission notice shall be included');
  });
});

describe('ported languages in the analyzer', () => {
  it('stem and tag real text', () => {
    const analyze = (code: string, text: string) => {
      const language = ported.find((l) => l.code === code);
      if (!language) throw new Error(code);
      return createAnalyzer(language).analyzeQuery(text);
    };
    // Two forms, one stem: from Lucene's tests, and for Slovenian from Orama's comments.
    expect(analyze('bg', 'градовете града')).toEqual(['bgград']);
    expect(analyze('lv', 'tirgiem tirgus')).toEqual(['lvtirg']);
    expect(analyze('gl', 'correspondente corresponderá')).toEqual(['glcorrespond']);
    expect(analyze('sq', 'malet maleve')).toEqual(['sqmal']);
    expect(analyze('sl', 'hišah hišam')).toEqual(['slhiš']);
    // Wikimedia's documentation example (its seven words, one of them twice): one stem.
    expect(analyze('sk', 'slovník slovníka slovníkom slovníky slovníkov slovníkoch')).toEqual(['skslovník']);
    expect(analyze('bn', 'বাড়ী বারী')).toEqual(['bnবার']);
    // Lucene's normalizer writes వు as మ (TestTeluguFilters), so both forms index as వస్తుమ.
    expect(analyze('te', 'వస్తువులు వస్తువు')).toEqual(['teవస్తుమ']);
  });
});

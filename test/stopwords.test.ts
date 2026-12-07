// The bundled stop word lists, and how match() applies them.
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { languages } from '../src/all';
import { defineSearchTable, findLanguage, stopWordKey } from '../src/index';
import { english } from '../src/languages/en';
import { spanish } from '../src/languages/es';
import * as lists from '../src/stopwords';

const docs = defineSearchTable({ name: 'docs_fts', columns: ['body'] });
const byLanguage = Object.entries(lists).map(([exportName, words]) => {
  const name = exportName.replace(/StopWords$/, '');
  const language = languages.find((l) => l.name.toLowerCase() === name);
  return { exportName, language, words };
});

describe('stop word lists', () => {
  it('has one list for each of 20 languages, each named after its language', () => {
    expect(byLanguage).toHaveLength(20);
    for (const { exportName, language } of byLanguage) expect(language, exportName).toBeDefined();
  });

  it('holds single words in NFC, each with a letter', () => {
    for (const { exportName, words } of byLanguage) {
      expect(words.size, exportName).toBeGreaterThan(50);
      for (const w of words) {
        expect(w, exportName).toBe(w.normalize('NFC'));
        expect(w, exportName).toMatch(/^\S+$/);
        expect(w, exportName).toMatch(/\p{L}/u);
      }
    }
  });

  it('every word in every list is left out of a query in its language', () => {
    for (const { language, words } of byLanguage) {
      const without = docs.match('zqxj', language ?? null);
      for (const w of words) expect(docs.match(`${w} zqxj`, language ?? null, { stopWords: words }), `${language?.code} ${w}`).toBe(without);
    }
  });
});

describe('match() with stop words', () => {
  it('compares after case and accent folding, as FTS5 does', () => {
    const { spanishStopWords } = lists;
    expect(docs.match('MÁS noches', spanish, { stopWords: spanishStopWords })).toBe(docs.match('noches', spanish));
    expect(docs.match('Él tenía noches', spanish, { stopWords: spanishStopWords })).toBe(docs.match('noches', spanish));
  });

  it('matches Persian typed with the Persian yeh and keheh against the list', () => {
    const persian = findLanguage('fa', languages);
    const word = [...lists.persianStopWords].find((w) => w.includes('ي'));
    expect(word).toBeDefined();
    const typed = (word as string).replaceAll('ي', 'ی');
    expect(docs.match(`${typed} کتاب`, persian ?? null, { stopWords: lists.persianStopWords })).toBe(docs.match('کتاب', persian ?? null));
  });

  it('keeps the name علي although على is a stop word', () => {
    const arabic = findLanguage('ar', languages) ?? null;
    expect(lists.arabicStopWords.has('على')).toBe(true);
    expect(docs.match('علي كتاب', arabic, { stopWords: lists.arabicStopWords })).toBe(docs.match('علي كتاب', arabic));
  });

  it('keeps every word when all of them are stop words', () => {
    expect(docs.match('the and of', english, { stopWords: lists.englishStopWords })).toBe(docs.match('the and of', english));
  });

  it('works with a set of your own, in any case or accents', () => {
    expect(docs.match('Las noches', spanish, { stopWords: new Set(['LAS']) })).toBe(docs.match('noches', spanish));
    expect(stopWordKey('Ánimo')).toBe('animo');
  });
});

describe('stop word bundles', () => {
  it('importing one list brings only that list', async () => {
    const out = await build({
      stdin: { contents: `export { spanishStopWords } from './src/stopwords';`, resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts' },
      bundle: true, minify: true, format: 'esm', platform: 'neutral', write: false, logLevel: 'silent',
    });
    const text = out.outputFiles[0]?.text ?? '';
    expect(text).toContain('"nosotros"');
    expect(text).not.toContain('"aurions"'); // French
    expect(text).not.toContain('"whom"'); // English
  });
});

import { describe, expect, it } from 'vitest';
import { languages } from '../src/all';
import { ANALYZER_VERSION, createAnalyzer, findLanguage, foldDiacritics } from '../src/index';
import { cleanStem, MAX_WORD_LENGTH, WORD_PATTERN } from '../src/internals';
import { PRE_NORMALIZE } from '../src/normalize';
import { english } from '../src/languages/en';
import { spanish } from '../src/languages/es';
import { french } from '../src/languages/fr';
import { german } from '../src/languages/de';
import { hindi } from '../src/languages/hi';
import { persian } from '../src/languages/fa';
import { turkish } from '../src/languages/tr';
import { arabic } from '../src/languages/ar';
import { tamil } from '../src/languages/ta';
import { ukrainian } from '../src/languages/uk';
import { russian } from '../src/languages/ru';
import { realWords, sample, sampleKey } from './samples';


const serbianLike = () => languages.find((l) => l.code === 'sr') as (typeof languages)[number];

describe('the whole pipeline against upstream', () => {
  // Each upstream vocabulary word, run through analyzeText as text (not one token at a time),
  // must give upstream's stem as exactly one tagged token. This catches splitting a word before
  // the stemmer sees it, which a per-word test can't. Upstream also lists a few hyphenated or
  // punctuated forms (adatbázis-központú); FTS5 splits those anyway, so they're skipped, and
  // there must be few of them.
  const oneWord = new RegExp(`^${WORD_PATTERN.source}$`, 'u');
  for (const language of languages.filter((l) => !l.createSplitter)) {
    it(`${language.code}: every sample word gives upstream's stem, tagged, as one token`, () => {
      const analyzer = createAnalyzer(language);
      const stemmer = language.createStemmer();
      const pre = PRE_NORMALIZE[language.code];
      // Where this package normalizes a word before stemming (Arabic letters, the Indic nukta),
      // the expected stem is Snowball's stem of the normalized word; elsewhere, upstream's own.
      // Few words may be affected, so the comparison with upstream stays meaningful.
      const expected = ([word, stem]: [string, string]) => {
        const normalized = pre ? pre(word) : word;
        const s = cleanStem(normalized === word ? stem : stemmer.stemWord(normalized));
        return s ? language.code + s : '';
      };
      const pairs = realWords[sampleKey(language)] ?? [];
      const words = pairs.filter(([word]) => oneWord.test(word));
      expect(words.length / pairs.length).toBeGreaterThan(0.98);
      if (pre) expect(words.filter(([w]) => pre(w) !== w).length / words.length).toBeLessThan(0.05);
      // The word's own stem comes first; a word with accents may add the stem of the word without them.
      const wrong = words
        .map((pair) => [pair[0], analyzer.analyzeText(pair[0]).split(' ')[0], expected(pair)])
        .filter(([, got, want]) => got !== want);
      expect(wrong.slice(0, 5), `${wrong.length} differ`).toEqual([]);
    });
  }
});

describe('analyzer', () => {
  it('stems and tags text, and queries the same way', () => {
    const es = createAnalyzer(spanish);
    expect(es.analyzeText('Las noches de verano')).toBe('eslas esnoch esde esveran');
    expect(es.analyzeQuery('noche, noches y NOCHES')).toEqual(['esnoch', 'esy']);
    expect(createAnalyzer(german).analyzeQuery('noch')).toEqual(['denoch']);
  });

  it('indexes the stem of an accented word without its accents too, where it differs', () => {
    const es = createAnalyzer(spanish);
    expect(es.analyzeText('también')).toBe('estambien estambi');
    expect(es.analyzeQuery('tambien')).toEqual(['estambi']);
    expect(es.analyzeQuery('también')).toEqual(['estambien']);
    // No extra stem when the word has no accents, or when the accents only change the stem's accents.
    expect(es.analyzeText('noches')).toBe('esnoch');
    expect(createAnalyzer(french).analyzeText('élèves')).toBe('frélev');
    // Only Latin letters are folded, as FTS5 does: Cyrillic й and Greek tonos stay.
    expect(createAnalyzer(russian).analyzeText('мой').split(' ')).toHaveLength(1);
  });

  it('can leave stems untagged', () => {
    expect(createAnalyzer(spanish, { tag: false }).analyzeText('noches')).toBe('noch');
  });

  it('removes French elision before stemming', () => {
    expect(createAnalyzer(french).analyzeText("l'avion d’avions")).toBe('fravion fravion');
  });

  it('keeps an English possessive as one token', () => {
    expect(createAnalyzer(english).analyzeText("the cat's toys")).toBe('enthe encat entoy');
  });

  it('keeps Hindi words whole, vowel signs included, and drops the nukta', () => {
    const hi = createAnalyzer(hindi);
    expect(hi.analyzeText('किताबें').split(' ')).toHaveLength(1);
    expect(hi.analyzeText('क़लम')).toBe(hi.analyzeText('कलम'));
  });

  it('gives Persian words written with a zero-width non-joiner to the stemmer whole', () => {
    // Upstream: آئین\u200Cها stems to آیین. Split at the joiner, it would be two words.
    expect(createAnalyzer(persian).analyzeText('آئین\u200Cها')).toBe('faآیین');
  });

  it('maps Persian keyboard letters to Arabic ones for the Arabic stemmer', () => {
    const ar = createAnalyzer(arabic);
    // كتابي typed with Persian keheh and Farsi yeh.
    expect(ar.analyzeText('کتابی')).toBe(ar.analyzeText('كتابي'));
  });

  it('lowercases Turkish dotted and dotless I correctly', () => {
    const tr = createAnalyzer(turkish);
    expect(tr.analyzeText('IŞIK')).toBe(tr.analyzeText('ışık'));
  });

  it('gives word offsets in the original text', () => {
    expect(createAnalyzer(spanish).tokenSpans('¡Hola, mundo!')).toEqual([
      { text: 'Hola', start: 1, end: 5 },
      { text: 'mundo', start: 7, end: 12 },
    ]);
  });

  it('handles empty input', () => {
    const es = createAnalyzer(spanish);
    expect(es.analyzeText('')).toBe('');
    expect(es.analyzeQuery('  ¿? ')).toEqual([]);
  });

  it('carries the analyzer version, which names the Snowball release', () => {
    expect(createAnalyzer(spanish).version).toBe(ANALYZER_VERSION);
    expect(createAnalyzer(spanish).outputVersion).toBe(spanish.outputVersion);
    // A language of your own needn't give one.
    const { outputVersion: _, ...own } = spanish;
    expect(createAnalyzer(own).outputVersion).toBe(1);
    expect(ANALYZER_VERSION).toMatch(/\+snowball-3\.2\.1$/);
  });
});

describe('findLanguage', () => {
  it('matches BCP 47 tags by their language subtag, and aliases', () => {
    expect(findLanguage('pt-BR', languages)?.code).toBe('pt');
    expect(findLanguage('ES', languages)?.code).toBe('es');
    expect(findLanguage('nb', languages)?.code).toBe('no');
    // A language passed with a code wins over another language's alias for it, in any order.
    const croatian = { ...serbianLike(), code: 'hr', name: 'Croatian' };
    expect(findLanguage('hr', [...languages, croatian])).toBe(croatian);
    expect(findLanguage('hr', [croatian, ...languages])).toBe(croatian);
    expect(findLanguage('ko', languages)).toBeUndefined();
    expect(findLanguage('es', [german])).toBeUndefined();
  });
});

describe('real-world input', () => {
  it('stems NFD text exactly as NFC, in every language', () => {
    for (const language of languages) {
      const analyzer = createAnalyzer(language);
      const differ = (sample[sampleKey(language)] ?? [])
        .map(([word]) => word)
        .filter((word) => analyzer.analyzeText(word.normalize('NFD')) !== analyzer.analyzeText(word));
      expect(differ.slice(0, 3), `${language.code}: ${differ.length} differ`).toEqual([]);
    }
  }, 60_000); // every language's sample, twice: slow on a busy machine

  it('highlights what was indexed: the index stems are stemWord of each span, and of it without accents', () => {
    for (const language of languages) {
      const untagged = createAnalyzer(language, { tag: false });
      const differ = (sample[sampleKey(language)] ?? [])
        .map(([word]) => word)
        .filter((word) => {
          const own = untagged.tokenSpans(word).map((s) => untagged.stemWord(s.text)).filter(Boolean);
          const bare = untagged.tokenSpans(word).map((s) => untagged.stemWord(foldDiacritics(s.text))).filter(Boolean);
          const indexed = untagged.analyzeText(word).split(' ').filter(Boolean);
          return !own.every((s) => indexed.includes(s)) || !indexed.every((s) => own.includes(s) || bare.includes(s));
        });
      expect(differ.slice(0, 3), `${language.code}: ${differ.length} differ`).toEqual([]);
    }
    expect(createAnalyzer(hindi).stemWord('क़लम')).toBe(createAnalyzer(hindi, { tag: false }).analyzeText('कलम'));
  }, 60_000);

  it('maps alef maksura to yeh for Arabic', () => {
    const ar = createAnalyzer(arabic);
    expect(ar.analyzeText('مستشفى')).toBe(ar.analyzeText('مستشفي'));
  });

  it('treats apostrophe variants as an apostrophe', () => {
    const uk = createAnalyzer(ukrainian);
    for (const apostrophe of ['’', 'ʼ', '‘', '＇']) {
      expect(uk.analyzeText(`п${apostrophe}ять`)).toBe(uk.analyzeText("п'ять"));
    }
    expect(createAnalyzer(french).analyzeText('lʼavion')).toBe('fravion');
    expect(createAnalyzer(english).analyzeText('cat‘s cat`s')).toBe('encat encat');
  });

  it('removes soft hyphens inside words', () => {
    const de = createAnalyzer(german);
    expect(de.analyzeText('Haus­tür')).toBe(de.analyzeText('Haustür'));
    expect(de.tokenSpans('Haus­tür')).toHaveLength(1);
  });

  it('skips words longer than MAX_WORD_LENGTH', () => {
    const ta = createAnalyzer(tamil);
    const long = 'க'.repeat(MAX_WORD_LENGTH + 1);
    expect(ta.analyzeText(`${long} கள்`).split(' ')).toHaveLength(1);
    expect(ta.stemWord(long)).toBe('');
  });

  it('counts query stems once after FTS5 accent folding', () => {
    // French stems keep accents (été stays été), which FTS5 then folds to ete.
    expect(createAnalyzer(french).analyzeQuery('été ete')).toEqual(['frété']);
  });
});

describe('API details', () => {
  it('exports a WORD_PATTERN without state between calls', () => {
    expect([WORD_PATTERN.test('abc'), WORD_PATTERN.test('abc'), WORD_PATTERN.test('abc')]).toEqual([true, true, true]);
  });

  it('treats null and undefined as empty text, and rejects other types', () => {
    const es = createAnalyzer(spanish);
    expect(es.analyzeText(null)).toBe('');
    expect(es.analyzeQuery(undefined)).toEqual([]);
    expect(es.tokenSpans(null)).toEqual([]);
    expect(() => es.analyzeText(123 as unknown as string)).toThrow(/expects a string, got number/);
  });

  it('rejects language codes that cannot be stem tags', () => {
    expect(() => createAnalyzer({ ...spanish, code: 'EN_us' })).toThrow(RangeError);
  });

  it('trims language tags', () => {
    expect(findLanguage(' es-MX ', languages)?.code).toBe('es');
  });
});

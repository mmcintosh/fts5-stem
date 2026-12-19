// Synonym lists: reading the rules, and what match(), the highlighter and correct() do with them,
// against real FTS5 tables (node:sqlite), fuzzed too.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { defineSearchTable, defineSynonyms, defineWordList, type MatchOptions, sqliteRunner } from '../src/index';
import type { Language } from '../src/language';
import { chinese } from '../src/languages/zh';
import { english } from '../src/languages/en';
import { spanish } from '../src/languages/es';
import { englishStopWords, spanishStopWords } from '../src/stopwords';

const docs = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });
const ROWS: [Language, string, string][] = [
  [spanish, 'Coches rojos', 'Un coche rojo en la calle'],
  [spanish, 'El automóvil', 'Historia del automóvil eléctrico'],
  [spanish, 'Autos usados', 'Venta de autos usados'],
  [spanish, 'Hoteles en Nueva York', 'Un hotel barato en Nueva York'],
  [spanish, 'NYC', 'Guía de NYC para viajeros'],
  [spanish, 'Portátiles', 'El mejor portátil del año'],
  [spanish, 'Laptop', 'Una laptop ligera'],
  [spanish, 'Pan de queso', 'Receta de pan de queso'],
  [spanish, 'Chipá', 'El chipá paraguayo'],
  [spanish, 'Motos', 'Una moto y un coche'],
  [spanish, 'York', 'La ciudad de York, en Inglaterra'],
  [spanish, 'Vehículo', 'Un vehículo eléctrico'],
  [chinese, '电脑', '我的电脑很快'],
  [chinese, '计算机', '计算机科学'],
];
const db = new DatabaseSync(':memory:');
for (const sql of docs.createSql()) db.exec(sql);
for (const [i, [language, ...values]] of ROWS.entries()) db.prepare(docs.insertSql()).run(...docs.insertParams(i + 1, language, values));

const synonyms = defineSynonyms(spanish, [
  'coche, auto, automóvil',
  'nyc, nueva york',
  'portátil => laptop',
  'pan de queso, chipá',
  'automóvil, vehículo',
]);
const titles = (q: string, options: MatchOptions = {}, languages: Language | Language[] = spanish) => {
  const m = docs.match(q, languages, { synonyms, ...options });
  return m ? db.prepare('SELECT title FROM docs_fts WHERE docs_fts MATCH ? ORDER BY rowid').all(m).map((r) => r.title as string) : [];
};
const without = (q: string, options: MatchOptions = {}) => titles(q, { ...options, synonyms: [] });

describe('defineSynonyms', () => {
  it('reads groups that find each other, and rules that go one way', () => {
    const list = defineSynonyms(spanish, ['coche, auto', 'portátil => laptop, notebook', 'a, b => c']);
    expect(list.synonymsOf(['coche'])).toEqual([['auto']]);
    expect(list.synonymsOf(['auto'])).toEqual([['coche']]);
    expect(list.synonymsOf(['portátil'])).toEqual([['laptop'], ['notebook']]);
    expect(list.synonymsOf(['laptop'])).toEqual([]);
    expect(list.synonymsOf(['a'])).toEqual([['c']]);
    expect(list.synonymsOf(['b'])).toEqual([['c']]);
  });

  it('compares words through their stems, ignoring case and accents', () => {
    for (const w of ['coches', 'COCHE', 'Coche']) expect(synonyms.synonymsOf([w]), w).toEqual([['auto'], ['automóvil']]);
    expect(synonyms.synonymsOf(['automoviles'])).toEqual([['coche'], ['auto'], ['vehículo']]);
    expect(synonyms.synonymsOf(['Nueva', 'York'])).toEqual([['nyc']]);
    expect(synonyms.synonymsOf(['york'])).toEqual([]);
  });

  it('merges the entries a word is in, without following synonyms of synonyms', () => {
    // automóvil is in two groups: it finds both. coche finds automóvil, not vehículo.
    expect(synonyms.synonymsOf(['automóvil'])).toEqual([['coche'], ['auto'], ['vehículo']]);
    expect(synonyms.synonymsOf(['coche'])).toEqual([['auto'], ['automóvil']]);
  });

  it('reads one string of lines, skipping blank lines and comments', () => {
    const list = defineSynonyms(spanish, '# vehicles\ncoche, auto\r\n\n   \nnyc => nueva york\n');
    expect(list.synonymsOf(['auto'])).toEqual([['coche']]);
    expect(list.synonymsOf(['nyc'])).toEqual([['nueva', 'york']]);
    expect(list.longest).toBe(1);
    expect(synonyms.longest).toBe(3);
  });

  it('knows every word of every entry, on either side', () => {
    for (const w of ['coches', 'nueva', 'York', 'laptop', 'queso']) expect(synonyms.has(w), w).toBe(true);
    expect(synonyms.has('moto')).toBe(false);
  });

  it("matches a language written without spaces as it's typed", () => {
    const list = defineSynonyms(chinese, ['电脑, 计算机']);
    expect(list.synonymsOf(['电脑'])).toEqual([['计算机']]);
  });

  it('rejects rules it cannot read, and too many synonyms', () => {
    expect(() => defineSynonyms(spanish, ['coche'])).toThrow(RangeError);
    expect(() => defineSynonyms(spanish, ['coche, , auto'])).toThrow(RangeError);
    expect(() => defineSynonyms(spanish, ['a => b => c'])).toThrow(RangeError);
    expect(() => defineSynonyms(spanish, ['=> b'])).toThrow(RangeError);
    expect(() => defineSynonyms(spanish, ['a, ¿?'])).toThrow(RangeError);
    expect(() => defineSynonyms(spanish, [3 as unknown as string])).toThrow(TypeError);
    const many = Array.from({ length: 12 }, (_, i) => `palabra${i}`).join(', ');
    expect(() => defineSynonyms(spanish, [many])).toThrow(/maxSynonyms/);
    expect(defineSynonyms(spanish, [many], { maxSynonyms: 11 }).synonymsOf(['palabra0'])).toHaveLength(11);
    expect(() => defineSynonyms(spanish, [], { maxSynonyms: 0 })).toThrow(RangeError);
  });
});

describe('match() with synonyms', () => {
  it('finds rows through a synonym and its stems', () => {
    expect(without('coche')).toEqual(['Coches rojos', 'Motos']);
    expect(titles('coche')).toEqual(['Coches rojos', 'El automóvil', 'Autos usados', 'Motos']);
    expect(titles('automoviles')).toEqual(['Coches rojos', 'El automóvil', 'Autos usados', 'Motos', 'Vehículo']);
  });

  it('searches an entry of several words as a phrase, and finds it from the other side', () => {
    expect(titles('nyc')).toEqual(['Hoteles en Nueva York', 'NYC']);
    expect(titles('hotel nueva york')).toEqual(['Hoteles en Nueva York']);
    expect(titles('nueva york')).toEqual(['Hoteles en Nueva York', 'NYC']);
    // The words typed are searched as without the list: all of them, or with any word, one.
    expect(docs.match('nueva york', spanish, { synonyms })).toBe(
      '((({title body} : "nueva" OR {title_stem body_stem} : ("esnuev")) AND ({title body} : "york" OR {title_stem body_stem} : ("esyork"))) OR ({title body} : "nyc" OR {title_stem body_stem} : ("esnyc")))',
    );
    expect(titles('nueva york', { mode: 'any' })).toEqual(['Hoteles en Nueva York', 'NYC', 'York']);
    // York alone is no entry.
    expect(titles('york')).toEqual(['Hoteles en Nueva York', 'York']);
  });

  it('follows a rule one way only', () => {
    expect(titles('portátil')).toEqual(['Portátiles', 'Laptop']);
    expect(titles('laptop')).toEqual(['Laptop']);
  });

  it('matches an entry with a stop word before stop words are left out', () => {
    expect(titles('pan de queso', { stopWords: spanishStopWords })).toEqual(['Pan de queso', 'Chipá']);
    expect(titles('chipá')).toEqual(['Pan de queso', 'Chipá']);
  });

  it('always finds what the search finds without synonyms', () => {
    for (const q of ['coche rojo', 'nueva york', 'pan de queso', 'portátil', 'auto OR moto', '-coche moto', 'york']) {
      for (const mode of ['all', 'any'] as const) {
        for (const stopWords of [undefined, spanishStopWords]) {
          const options: MatchOptions = stopWords ? { mode, stopWords } : { mode };
          expect(titles(q, options), `${q} ${mode} ${!!stopWords}`).toEqual(expect.arrayContaining(without(q, options)));
        }
      }
    }
  });

  it('expands each word of an OR, and excludes the synonyms of an excluded word', () => {
    expect(titles('moto OR laptop')).toEqual(['Laptop', 'Motos']);
    expect(titles('portátil OR moto')).toEqual(['Portátiles', 'Laptop', 'Motos']);
    expect(titles('eléctrico -automóvil')).toEqual([]);
    expect(without('eléctrico -automóvil')).toEqual(['Vehículo']);
  });

  it('leaves alone a phrase and the word being typed', () => {
    expect(titles('"coche"')).toEqual(without('"coche"'));
    expect(docs.match('"nueva york"', spanish, { synonyms })).toBe(docs.match('"nueva york"', spanish));
    expect(docs.match('coche', spanish, { synonyms, prefix: true })).toBe(docs.match('coche', spanish, { prefix: true }));
    expect(titles('coche ', { prefix: true })).toEqual(titles('coche'));
  });

  it('changes nothing without a list, or with a list that has none of the words', () => {
    for (const q of ['noche', 'moto rápida', '-x y', '"a b"']) {
      expect(docs.match(q, spanish, { synonyms: [] })).toBe(docs.match(q, spanish));
      expect(docs.match(q, spanish, { synonyms })).toBe(docs.match(q, spanish));
    }
  });

  it('uses several lists, each in its own language', () => {
    const en = defineSynonyms(english, ['car, automobile']);
    expect(docs.match('cars', [english, spanish], { synonyms: [synonyms, en] })).toContain('"automobile"');
    expect(docs.match('cars', [english, spanish], { synonyms: [synonyms, en] })).not.toContain('"auto"');
  });

  it('works in a language written without spaces', () => {
    const zh = defineSynonyms(chinese, ['电脑, 计算机']);
    expect(titles('电脑', { synonyms: zh }, chinese)).toEqual(['电脑', '计算机']);
  });

  it("doesn't count synonyms against maxWords", () => {
    const zh = defineSynonyms(chinese, ['电脑, 计算机科学']);
    const m = docs.match('电脑 我的', chinese, { synonyms: zh, maxWords: 2 });
    expect(m).toContain('计算机');
    expect(m).toContain('我的');
  });

  it('never produces an FTS5 error, with hostile rules and queries', () => {
    const odd = defineSynonyms(spanish, ['"comillas", NEAR, OR, AND', "l'avion, x*", 'a\u0000b, c', 'nueva york nueva, ny']);
    const alphabet = ['coche', 'nueva', 'york', 'NEAR', 'OR', 'AND', '"', '-', '*', "l'avion", 'x', 'c', 'a\u0000b', ' ', ' ', 'de', 'pan', 'queso'];
    let seed = 5;
    const rnd = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 1500; i++) {
      const q = Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join(' ');
      const options: MatchOptions = { synonyms: [synonyms, odd], mode: rnd() < 0.5 ? 'any' : 'all', prefix: rnd() < 0.3, stopWords: spanishStopWords };
      const m = docs.match(q, spanish, options);
      expect(() => m && db.prepare('SELECT rowid FROM docs_fts WHERE docs_fts MATCH ?').all(m), `${q} ${m}`).not.toThrow();
    }
  });
});

describe('highlighter with synonyms', () => {
  const marked = (text: string, q: string) =>
    docs
      .highlighter(q, spanish, { synonyms })
      .pieces(text)
      .filter((p) => p.hit)
      .map((p) => p.text);

  it('marks synonyms, through their stems, and an entry of several words as a phrase', () => {
    expect(marked('Un coche, dos autos y un automóvil', 'coche')).toEqual(['coche', 'autos', 'automóvil']);
    expect(marked('De NYC a Nueva York, no a York', 'nyc')).toEqual(['NYC', 'Nueva York']);
    expect(marked('Laptop o portátil', 'laptop')).toEqual(['Laptop']);
  });

  it('marks something in a row exactly when match() matches it', () => {
    for (const q of ['coche', 'nyc', 'nueva york', 'portátil', 'pan de queso', 'chipá eléctrico', 'auto OR moto', 'automóvil -rojo']) {
      for (const mode of ['all', 'any'] as const) {
        const m = docs.match(q, spanish, { synonyms, mode });
        const found = new Set(m ? db.prepare('SELECT rowid FROM docs_fts WHERE docs_fts MATCH ?').all(m).map((r) => Number(r.rowid)) : []);
        const marks = docs.highlighter(q, spanish, { synonyms, mode });
        for (const [i, [language, title, body]] of ROWS.entries()) {
          if (language !== spanish) continue;
          const hit = marks.ranges(title).length + marks.ranges(body).length > 0;
          // A row match() found has marks. In `any` mode with no exclusion, one it didn't find has none
          // (in `all` mode, a row with some of the words but not all has marks, as without synonyms).
          if (found.has(i + 1)) expect(hit, `${q} ${mode}: ${title}`).toBe(true);
          else if (mode === 'any' && !q.includes('-')) expect(hit, `${q} ${mode}: ${title}`).toBe(false);
        }
      }
    }
  });
});

describe('correct() with synonyms', () => {
  const table = defineSearchTable({ name: 'small_fts', columns: ['body'] });
  const words = defineWordList(table);
  const small = new DatabaseSync(':memory:');
  for (const sql of [...table.createSql(), ...words.createSql()]) small.exec(sql);
  for (const [i, body] of ['The automobile museum', 'Cars and automobiles', 'New York hotels'].entries()) {
    small.prepare(table.insertSql()).run(...table.insertParams(i + 1, english, [body]));
  }
  const runner = sqliteRunner(small);
  const en = defineSynonyms(english, ['automobile, motorcar', 'nyc, new york', 'hotel, hostel']);

  it('leaves a word the list has, even if the table lacks it', async () => {
    await words.refresh(runner);
    // Without the list, hostels would be taken for a typo of hotels.
    expect((await words.correct(runner, 'hostels', english)).query).toBe('hotels');
    expect(await words.correct(runner, 'hostels museum', english, { synonyms: en })).toEqual({ query: 'hostels museum', corrections: [] });
    expect((await words.correct(runner, 'automobil nyc', english, { synonyms: en, stopWords: englishStopWords })).query).toBe('automobil nyc');
    expect((await words.correct(runner, 'musem nyc', english, { synonyms: en })).query).toBe('museum nyc');
  });
});

// Search box syntax: parseQuery, and match() with phrases, exclusions, OR and prefixes, against a
// real FTS5 table (node:sqlite). The fuzz test checks its two promises: no input gives
// an FTS5 error, and none matches a row that has none of its words.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { defineSearchTable, parseQuery } from '../src/index';
import { english } from '../src/languages/en';
import { spanish } from '../src/languages/es';
import type { Language } from '../src/language';
import { spanishStopWords } from '../src/stopwords';

const terms = (q: string, options = {}) => {
  const { groups, excluded } = parseQuery(q, options);
  const show = (t: { words: readonly string[]; phrase: boolean; prefix: boolean }) =>
    `${t.phrase ? `"${t.words.join(' ')}"` : t.words.join(' ')}${t.prefix ? '*' : ''}`;
  return { groups: groups.map((g) => g.map(show).join(' | ')), excluded: excluded.map(show) };
};

describe('parseQuery', () => {
  it('reads plain words, phrases, exclusions and OR', () => {
    expect(terms('noches de verano')).toEqual({ groups: ['noches', 'de', 'verano'], excluded: [] });
    expect(terms('"noches de" verano')).toEqual({ groups: ['"noches de"', 'verano'], excluded: [] });
    expect(terms('noches -verano -"de día"')).toEqual({ groups: ['noches'], excluded: ['verano', '"de día"'] });
    expect(terms('playa noche OR día verano')).toEqual({ groups: ['playa', 'noche | día', 'verano'], excluded: [] });
    expect(terms('a OR b OR "c d"')).toEqual({ groups: ['a | b | "c d"'], excluded: [] });
  });

  it('keeps hyphenated and punctuated words as plain words', () => {
    expect(terms('e-mail co-op')).toEqual({ groups: ['e', 'mail', 'co', 'op'], excluded: [] });
    expect(terms('-e-mail')).toEqual({ groups: [], excluded: ['"e mail"'] });
    expect(terms("l'avion, (noche)")).toEqual({ groups: ["l'avion", 'noche'], excluded: [] });
  });

  it('ignores stray operators', () => {
    expect(terms('OR noche OR')).toEqual({ groups: ['noche'], excluded: [] });
    expect(terms('noche OR -día playa')).toEqual({ groups: ['noche', 'playa'], excluded: ['día'] });
    expect(terms('noche - día')).toEqual({ groups: ['noche', 'día'], excluded: [] });
    expect(terms('or and not NOT AND')).toEqual({ groups: ['or', 'and', 'not', 'NOT', 'AND'], excluded: [] });
    expect(terms('"" - " ')).toEqual({ groups: [], excluded: [] });
  });

  it('joins with OR only a word or phrase just before it, not one before an exclusion', () => {
    expect(terms('noche -día OR playa')).toEqual({ groups: ['noche', 'playa'], excluded: ['día'] });
    expect(terms('noche OR OR playa')).toEqual({ groups: ['noche | playa'], excluded: [] });
  });

  it('reads typographic and fullwidth quotes, guillemets, and Unicode minus signs', () => {
    expect(terms('“noches de” verano')).toEqual({ groups: ['"noches de"', 'verano'], excluded: [] });
    expect(terms('«noches de» ＂verano＂')).toEqual({ groups: ['"noches de"', '"verano"'], excluded: [] });
    expect(terms('noche －verano −playa')).toEqual({ groups: ['noche'], excluded: ['verano', 'playa'] });
  });

  it('reads an unclosed quote as a phrase to the end', () => {
    expect(terms('noche "de verano')).toEqual({ groups: ['noche', '"de verano"'], excluded: [] });
  });

  it('with syntax words, treats everything as plain words', () => {
    expect(terms('"a b" -c OR d', { syntax: 'words' })).toEqual({ groups: ['a', 'b', 'c', 'OR', 'd'], excluded: [] });
  });

  it('makes the last word a prefix only while it is being typed', () => {
    const p = { prefix: true };
    expect(terms('noches de ver', p).groups).toEqual(['noches', 'de', 'ver*']);
    expect(terms('noches de ver ', p).groups).toEqual(['noches', 'de', 'ver']);
    expect(terms('noches de ver,', p).groups).toEqual(['noches', 'de', 'ver']);
    expect(terms('noches "de ver', p).groups).toEqual(['noches', '"de ver"*']);
    expect(terms('noches "de ver"', p).groups).toEqual(['noches', '"de ver"']);
    expect(terms('noches -ver', p)).toEqual({ groups: ['noches'], excluded: ['ver'] });
    expect(terms('noches ve', p).groups).toEqual(['noches', 've']);
    expect(terms('noches ve', { ...p, minPrefixLength: 2 }).groups).toEqual(['noches', 've*']);
    expect(terms('noches ver').groups).toEqual(['noches', 'ver']);
    expect(terms('किता', p).groups).toEqual(['किता*']);
  });

  it('counts a prefix from the last apostrophe or joiner, where FTS5 splits the word', () => {
    const p = { prefix: true };
    expect(terms("l'a", p).groups).toEqual(["l'a"]);
    expect(terms("l'av", p).groups).toEqual(["l'av"]);
    expect(terms("l'avi", p).groups).toEqual(["l'avi*"]);
    expect(terms('می\u200cخ', p).groups).toEqual(['می\u200cخ']);
  });

  it('does not take a word cut off by maxLength for a prefix', () => {
    expect(terms('noches verano', { prefix: true, maxLength: 10 }).groups).toEqual(['noches', 'ver']);
  });

  it('counts phrase words toward maxWords', () => {
    expect(terms('"a b c" d e', { maxWords: 4 }).groups).toEqual(['"a b c"', 'd']);
    expect(terms('a "b c d"', { maxWords: 2 }).groups).toEqual(['a', '"b"']);
  });

  it('leaves out an excluded phrase that maxWords would cut, rather than exclude more', () => {
    expect(terms('noche -"de verano"', { maxWords: 2 })).toEqual({ groups: ['noche'], excluded: [] });
    expect(terms('noche -e-mail', { maxWords: 2 })).toEqual({ groups: ['noche'], excluded: [] });
  });

  it('rejects maxWords and maxLength that are not whole numbers', () => {
    for (const bad of [1.5, Number.NaN, -1]) {
      expect(() => parseQuery('a', { maxWords: bad })).toThrow(RangeError);
      expect(() => parseQuery('a', { maxLength: bad })).toThrow(RangeError);
    }
    expect(parseQuery('a b', { maxWords: 0 }).groups).toEqual([]);
  });

  it('gives no terms for null, and rejects a bad minPrefixLength', () => {
    expect(parseQuery(null)).toEqual({ groups: [], excluded: [] });
    expect(() => parseQuery('a', { minPrefixLength: 0 })).toThrow(RangeError);
  });
});

const ROWS: [number, Language | null, string, string][] = [
  [1, spanish, 'Noches de verano', 'Las noches son largas en la playa'],
  [2, spanish, 'El día', 'Un día nocturno de verano'],
  [3, spanish, 'La noche', 'Una noche de invierno'],
  [4, english, 'Summer nights', 'Running on the beach at night'],
  [5, spanish, 'Nocturno', 'Música para la noche'],
  [6, spanish, 'Playa', 'Solo playa aquí'],
  // The canary: no query built from the fuzz alphabet below has any of its words or stems.
  [99, spanish, 'zzz', 'zzz zzz'],
];
const docs = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });
const db = new DatabaseSync(':memory:');
for (const sql of docs.createSql()) db.exec(sql);
const insert = db.prepare(docs.insertSql());
for (const [id, lang, title, body] of ROWS) insert.run(...docs.insertParams(id, lang, [title, body]));
const search = (match: string | null) =>
  match === null ? null : db.prepare('SELECT rowid FROM docs_fts WHERE docs_fts MATCH ? ORDER BY rowid').all(match).map((r) => Number(r.rowid));

describe('match() with search box syntax', () => {
  it('matches a quoted phrase exactly, without stems', () => {
    expect(search(docs.match('noche', spanish))).toEqual([1, 3, 5]);
    expect(search(docs.match('"noche"', spanish))).toEqual([3, 5]);
    expect(search(docs.match('"noche de invierno"', spanish))).toEqual([3]);
    expect(search(docs.match('"noche de verano"', spanish))).toEqual([]);
    expect(search(docs.match('"NOCHÉ de INVIERNO"', spanish))).toEqual([3]);
  });

  it('leaves out rows an excluded word would match, stems included', () => {
    expect(search(docs.match('noche -verano', spanish))).toEqual([3, 5]);
    expect(search(docs.match('noche -veranos', spanish))).toEqual([3, 5]);
    expect(search(docs.match('noche -"de verano"', spanish))).toEqual([3, 5]);
    expect(search(docs.match('noche -"verano"', spanish))).toEqual([3, 5]);
  });

  it('returns null for exclusions alone, instead of matching everything else', () => {
    expect(docs.match('-noche', spanish)).toBeNull();
    expect(docs.match('-noche -"de verano"', spanish)).toBeNull();
  });

  it('reads OR as either word, binding closer than the words around it', () => {
    expect(search(docs.match('invierno OR playa', spanish))).toEqual([1, 3, 6]);
    expect(search(docs.match('noche invierno OR playa', spanish))).toEqual([1, 3]);
    expect(search(docs.match('invierno OR playa OR nights', [spanish, english]))).toEqual([1, 3, 4, 6]);
  });

  it('keeps a repeated word that is part of an OR group', () => {
    expect(search(docs.match('playa OR invierno playa', spanish))).toEqual([1, 6]);
    expect(search(docs.match('playa invierno OR playa', spanish))).toEqual([1, 6]);
    expect(search(docs.match('playa OR noche playa OR verano', spanish))).toEqual([1, 6]);
    expect(search(docs.match('noche OR invierno noche', spanish))).toEqual([1, 3, 5]);
    expect(search(docs.match('noche -día OR playa', spanish))).toEqual([1]);
  });

  it('applies exclusions in mode any too', () => {
    expect(search(docs.match('invierno playa -noches', spanish, { mode: 'any' }))).toEqual([6]);
    expect(search(docs.match('invierno playa -largas', spanish, { mode: 'any' }))).toEqual([3, 6]);
  });

  it('finds words by the prefix being typed, and by its stem once typed in full', () => {
    expect(search(docs.match('noc', spanish, { prefix: true }))).toEqual([1, 2, 3, 5]);
    expect(search(docs.match('noc', spanish))).toEqual([]);
    expect(search(docs.match('día noct', spanish, { prefix: true }))).toEqual([2]);
    expect(search(docs.match('nights run', english, { prefix: true }))).toEqual([4]);
    expect(search(docs.match('"noche de inv', spanish, { prefix: true }))).toEqual([3]);
    expect(search(docs.match('no', spanish, { prefix: true }))).toEqual([]);
  });

  it('never leaves out a word that is being typed, quoted or joined by OR as a stop word', () => {
    const stop = { stopWords: spanishStopWords };
    expect(docs.match('noche para', spanish, stop)).toBe(docs.match('noche', spanish));
    expect(docs.match('noche para', spanish, { ...stop, prefix: true })).not.toBe(docs.match('noche', spanish));
    expect(search(docs.match('"para la noche"', spanish, stop))).toEqual([5]);
    expect(search(docs.match('noche para OR verano', spanish, stop))).toEqual([1, 5]);
    expect(docs.match('noche para OR para', spanish, stop)).toContain('"para"');
  });

  it('builds the same expression as before for plain words', () => {
    expect(docs.match('noches largas', spanish)).toBe(
      '({title body} : "noches" OR {title_stem body_stem} : ("esnoch")) AND ({title body} : "largas" OR {title_stem body_stem} : ("eslarg"))',
    );
  });
});

describe('the MATCH builder, fuzzed', () => {
  // Every character class the parser or FTS5 treats specially, plus words in several scripts. No
  // "z": the canary row's word can't be formed.
  const alphabet = ['a', 'no', 'noche', 'é', 'Ñ', 'क', '़', 'ि', 'ك', '‌', '’', "'", '"', '"', '-', '-', '*', '^', ':', '(', ')',
    '{', '}', '+', '\u0000', ' ', ' ', ' ', '\t', 'OR', 'OR', 'AND', 'NOT', 'NEAR', '1', '😀', '\uD800', '“', '»', '－', '−'];
  let seed = 7;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const queries = Array.from({ length: 2500 }, () =>
    Array.from({ length: 1 + Math.floor(rnd() * 14) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join(''),
  );
  const variants = [
    {},
    { prefix: true, minPrefixLength: 1 },
    { mode: 'any' as const, prefix: true },
    { syntax: 'words' as const, prefix: true, minPrefixLength: 1 },
    { stopWords: spanishStopWords, mode: 'any' as const },
  ];

  it('never gives an FTS5 error, and never matches a row with none of the words', () => {
    const failures: string[] = [];
    let built = 0;
    for (const options of variants) {
      for (const q of queries) {
        const match = docs.match(q, [spanish, english], options);
        if (match) built++;
        try {
          if (search(match)?.includes(99)) failures.push(`matched the canary: ${JSON.stringify(q)} → ${match}`);
        } catch (e) {
          failures.push(`${(e as Error).message}: ${JSON.stringify(q)} ${JSON.stringify(options)} → ${match}`);
        }
      }
    }
    expect(failures).toEqual([]);
    // Most queries have a word in them; the test would prove little if they were all null.
    expect(built).toBeGreaterThan(variants.length * 1250);
  }, 30_000);
});

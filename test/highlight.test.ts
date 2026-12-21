// The highlighter: what it marks for stems, accents, phrases, prefixes, exclusions and
// stop words, snippets, and, fuzzed against a real FTS5 table (node:sqlite), that it marks
// something in a row exactly when match() matches that row.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { defineSearchTable, type HighlightPiece, type Languages } from '../src/index';
import type { Language } from '../src/language';
import { french } from '../src/languages/fr';
import { hindi } from '../src/languages/hi';
import { spanish } from '../src/languages/es';
import { spanishStopWords } from '../src/stopwords';

const docs = defineSearchTable({ name: 'docs_fts', columns: ['body'] });
/** The marked words, as the text has them. */
const marked = (text: string, q: string, languages: Languages = spanish, options = {}) =>
  docs
    .highlighter(q, languages, options)
    .pieces(text)
    .filter((p) => p.hit)
    .map((p) => p.text);
const show = (pieces: HighlightPiece[]) => pieces.map((p) => (p.hit ? `[${p.text}]` : p.text)).join('');

describe('highlighter', () => {
  it('marks words matched through their stems, whole', () => {
    expect(marked('Las Noches de verano son largas', 'noche')).toEqual(['Noches']);
    expect(marked('Los veranos y el verano', 'VERANOS')).toEqual(['veranos', 'verano']);
    expect(marked('मैंने किताबें पढ़ीं', 'किताब', hindi)).toEqual(['किताबें']);
    expect(marked("L'avion et les avions", 'avion', french)).toEqual(["L'avion", 'avions']);
  });

  it('marks words with accents for a query typed without them, and the other way round', () => {
    expect(marked('Había una vez, también', 'habia tambien')).toEqual(['Había', 'también']);
    expect(marked('Habia una vez', 'había')).toEqual(['Habia']);
    expect(marked("L'école et les écoles", 'ecole', french)).toEqual(["L'école", 'écoles']);
  });

  it('marks a phrase only where its words come in order, without stems', () => {
    expect(show(docs.highlighter('"de verano"', spanish).pieces('noches de verano, verano de noches'))).toBe(
      'noches [de verano], verano de noches',
    );
    expect(marked('noches de veranos', '"de verano"')).toEqual([]);
    expect(marked('Noches, de: VERANO', '"noches de verano"')).toEqual(['Noches, de: VERANO']);
  });

  it('marks the prefix being typed, and the stems of the word as typed', () => {
    expect(marked('noches nocturnas y nada', 'noc', spanish, { prefix: true })).toEqual(['noches', 'nocturnas']);
    // Below minPrefixLength the word is searched as a whole word.
    expect(marked('no noches', 'no', spanish, { prefix: true })).toEqual(['no']);
    expect(marked('nocturno noches', 'noche', spanish, { prefix: true })).toEqual(['noches']);
    expect(marked('noches de verano', '"de ver', spanish, { prefix: true })).toEqual(['de verano']);
  });

  it('marks every word of an OR group, and no excluded word', () => {
    expect(marked('playa y verano y noche', 'playa OR verano')).toEqual(['playa', 'verano']);
    expect(marked('playa y verano y noche', 'playa -verano -"y noche"')).toEqual(['playa']);
  });

  it('leaves out stop words as match() does, unless the query has nothing else', () => {
    const options = { stopWords: spanishStopWords };
    expect(marked('noches de verano', 'noches de verano', spanish, options)).toEqual(['noches', 'verano']);
    expect(marked('noches de verano', 'de', spanish, options)).toEqual(['de']);
  });

  it("matches a row's stems in its own languages", () => {
    const marks = docs.highlighter('avions', [spanish, french]);
    expect(marks.pieces('les avions').filter((p) => p.hit)).toHaveLength(1);
    // Stems are tagged with their language: a French row isn't matched through Spanish stems.
    const es = docs.highlighter('noche', spanish);
    expect(es.ranges('noches', french)).toEqual([]);
    expect(es.ranges('noche', french)).toEqual([{ start: 0, end: 5 }]);
  });

  it('treats text without spaces as FTS5 does: one token per run of letters', () => {
    expect(marked('東京都に住む', '東京', null)).toEqual([]);
    expect(marked('東京都に住む', '東京都に住む', null)).toEqual(['東京都に住む']);
  });

  it('returns the whole text in pieces, and nothing for nothing', () => {
    const text = 'Las noches de verano, las noches.';
    const pieces = docs.highlighter('noche verano', spanish).pieces(text);
    expect(pieces.map((p) => p.text).join('')).toBe(text);
    expect(docs.highlighter('', spanish).pieces(text)).toEqual([{ text, hit: false }]);
    expect(docs.highlighter('-noche', spanish).ranges(text)).toEqual([]);
    expect(docs.highlighter('noche', spanish).pieces(null)).toEqual([]);
  });
});

describe('snippet', () => {
  const filler = (n: number) => Array.from({ length: n }, (_, i) => `palabra${i}`).join(' ');
  const text = `${filler(40)} una noche de verano ${filler(40)} otra noche ${filler(10)}`;

  it('picks the window with the most different terms, cut at word boundaries', () => {
    const pieces = docs.highlighter('noche verano', spanish).snippet(text, undefined, { maxLength: 120 });
    const s = show(pieces);
    expect(s).toContain('una [noche] de [verano]');
    expect(s.startsWith('… palabra')).toBe(true);
    expect(s.endsWith(' …')).toBe(true);
    const body = pieces.slice(1, -1).map((p) => p.text).join('');
    expect(body.length).toBeLessThanOrEqual(120);
    expect(text).toContain(body);
    expect(body).toMatch(/^palabra\d+ .* palabra\d+$/);
  });

  it('returns short text whole, and the start when nothing matched', () => {
    expect(show(docs.highlighter('noche', spanish).snippet('una noche', undefined, { maxLength: 120 }))).toBe('una [noche]');
    const none = docs.highlighter('playa', spanish).snippet(text, undefined, { maxLength: 50, ellipsis: '...' });
    expect(show(none)).toMatch(/^palabra0 .* \.\.\.$/);
  });

  it('cuts text without spaces in the middle rather than return nothing', () => {
    const long = '東'.repeat(500);
    const pieces = docs.highlighter('x', null).snippet(long, undefined, { maxLength: 100 });
    expect(pieces.map((p) => p.text).join('')).toBe(`${'東'.repeat(100)} …`);
  });

  it('rejects a bad length', () => {
    expect(() => docs.highlighter('x', null).snippet('x', undefined, { maxLength: 0 })).toThrow(RangeError);
    // The order and name before 0.1.0-alpha.8 say what changed, rather than misread the options.
    const old = docs.highlighter('x', null) as unknown as { snippet(t: string, ...rest: unknown[]): unknown };
    expect(() => old.snippet('x', { length: 100 })).toThrow(/\(text, languages, options\)/);
    expect(() => old.snippet('x', undefined, { length: 100 })).toThrow(/maxLength/);
    expect(() => old.snippet('x', undefined, spanish)).toThrow(/\(text, languages, options\)/);
    expect(() => old.snippet('x', {}, [spanish])).toThrow(/\(text, languages, options\)/);
    expect(() => old.snippet('x', undefined, [spanish])).toThrow(/\(text, languages, options\)/);
    expect(docs.highlighter('noche', spanish).snippet('una noche', [spanish])).toEqual(docs.highlighter('noche', spanish).snippet('una noche'));
  });
});

describe('highlighter against FTS5, fuzzed', () => {
  // Rows in three languages, words with and without accents, apostrophes, case and inflections.
  const VOCAB: [Language, string[]][] = [
    [spanish, ['noche', 'Noches', 'nochecita', 'verano', 'VERANOS', 'había', 'habian', 'también', 'tambien', 'café', 'cafes', 'niño', 'ninos', 'de', 'la']],
    [french, ["l'avion", 'avions', 'Avion', 'école', 'Écoles', 'ecole', 'été', 'ete', "aujourd'hui", "d'été", 'les', 'café']],
    [hindi, ['किताब', 'किताबें', 'पढ़ीं', 'पढ़ना', 'लड़का', 'लड़के', 'और']],
  ];
  const ALL = VOCAB.map(([l]) => l);
  let seed = 11;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)] as T;
  const SEPARATORS = [' ', ' ', ', ', ' - ', '. ', ' (', '; '];

  const db = new DatabaseSync(':memory:');
  for (const sql of docs.createSql()) db.exec(sql);
  const rows: { id: number; text: string; language: Language }[] = [];
  for (let id = 1; id <= 300; id++) {
    const [language, words] = pick(VOCAB);
    const n = 1 + Math.floor(random() * 6);
    const text = Array.from({ length: n }, () => pick(words)).reduce((s, w) => (s ? s + pick(SEPARATORS) + w : w), '');
    rows.push({ id, text, language });
    db.prepare(docs.insertSql()).run(...(docs.insertParams(id, language, [text]) as (string | number | null)[]));
  }
  const everyWord = VOCAB.flatMap(([, words]) => words);
  const query = () => {
    const kind = random();
    if (kind < 0.5) return { q: pick(everyWord), options: {} };
    if (kind < 0.75) return { q: `"${pick(everyWord)} ${pick(everyWord)}"`, options: {} };
    const word = [...pick(everyWord)];
    return { q: word.slice(0, 3 + Math.floor(random() * (word.length - 2))).join(''), options: { prefix: true } };
  };

  it('marks something in a row exactly when match() matches it', () => {
    const failures: string[] = [];
    let matches = 0;
    for (let i = 0; i < 400; i++) {
      const { q, options } = query();
      const m = docs.match(q, ALL, options);
      const found = new Set(
        m ? (db.prepare('SELECT rowid AS id FROM docs_fts WHERE docs_fts MATCH ?').all(m) as { id: number }[]).map((r) => r.id) : [],
      );
      const marks = docs.highlighter(q, ALL, options);
      for (const row of rows) {
        const hit = marks.ranges(row.text, row.language).length > 0;
        if (found.has(row.id)) matches++;
        if (hit !== found.has(row.id)) failures.push(`${q} ${JSON.stringify(options)} on "${row.text}": FTS5 ${found.has(row.id)}, marked ${hit}`);
      }
    }
    expect(failures.slice(0, 10)).toEqual([]);
    // Both outcomes are tested often: out of 120,000 query and row pairs.
    expect(matches).toBeGreaterThan(5000);
    expect(matches).toBeLessThan(100000);
  }, 60_000);
});

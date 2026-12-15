import { DatabaseSync } from 'node:sqlite';
import { eld } from 'eld/medium';
import { describe, expect, it } from 'vitest';
import { defineSearchTable, pickLanguages } from '../src/index';
import { english } from '../src/languages/en';
import { german } from '../src/languages/de';
import { norwegian } from '../src/languages/no';
import { portuguese } from '../src/languages/pt';
import { spanish } from '../src/languages/es';

const languages = [english, spanish, german];

describe('pickLanguages', () => {
  it('uses the best language alone when it is clearly ahead', () => {
    expect(pickLanguages({ es: 0.8, en: 0.3, de: 0.2 }, { languages })).toEqual([spanish]);
  });
  it('uses every language when the two best are close', () => {
    expect(pickLanguages({ es: 0.8, de: 0.75 }, { languages })).toEqual(languages);
  });
  it('uses every language when there are no scores', () => {
    for (const scores of [{}, null, undefined]) expect(pickLanguages(scores, { languages })).toEqual(languages);
  });
  it('ignores languages the table does not have, and scores that are not finite', () => {
    expect(pickLanguages({ pt: 0.9, es: 0.8, en: 0.3 }, { languages })).toEqual([spanish]);
    expect(pickLanguages({ en: Number.NaN, de: Number.POSITIVE_INFINITY, es: 0.8 }, { languages })).toEqual([spanish]);
    expect(pickLanguages({ fr: 0.9 }, { languages })).toEqual(languages);
  });
  it('uses a language that is the only one scored, whatever its score', () => {
    expect(pickLanguages({ es: 0.01 }, { languages })).toEqual([spanish]);
    expect(pickLanguages({ es: -12 }, { languages })).toEqual([spanish]);
  });
  it('reads tags as findLanguage does, and two tags of one language do not compete', () => {
    expect(pickLanguages({ 'pt-BR': 0.9, es: 0.2 }, { languages: [portuguese, spanish] })).toEqual([portuguese]);
    const nordic = [norwegian, english];
    expect(pickLanguages({ nb: 0.8, nn: 0.79, en: 0.3 }, { languages: nordic })).toEqual([norwegian]);
    expect(pickLanguages({ nn: 0.79, nb: 0.8, en: 0.3 }, { languages: nordic })).toEqual([norwegian]);
    expect(pickLanguages({ en: 0.75, nn: 0.79, nb: 0.8 }, { languages: nordic })).toEqual(nordic);
    expect(pickLanguages({ nn: 0.3, en: 0.75, nb: 0.8 }, { languages: nordic })).toEqual(nordic);
  });
  it('takes a margin', () => {
    expect(pickLanguages({ es: 0.8, de: 0.75 }, { languages, margin: 0.01 })).toEqual([spanish]);
    expect(pickLanguages({ es: 0.8, de: 0.5 }, { languages, margin: 0.5 })).toEqual(languages);
    // A tie is never a decision, not even with no margin.
    expect(pickLanguages({ es: 0.8, de: 0.8 }, { languages, margin: 0 })).toEqual(languages);
    for (const margin of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => pickLanguages({ es: 1 }, { languages, margin })).toThrow(RangeError);
    }
  });
  it('takes a fallback: one language, several, or none', () => {
    expect(pickLanguages({}, { languages, fallback: english })).toEqual([english]);
    expect(pickLanguages({}, { languages, fallback: [english, german] })).toEqual([english, german]);
    expect(pickLanguages({}, { languages, fallback: null })).toEqual([]);
    expect(pickLanguages({ es: 0.8 }, { languages, fallback: english })).toEqual([spanish]);
  });
});

describe('with a real detector (ELD)', () => {
  const pick = (text: string, fallback?: typeof english) =>
    pickLanguages(eld.detect(text).getScores(), fallback ? { languages, fallback } : { languages });

  it('indexes untagged rows in their language and finds them in the query language', () => {
    const docs = defineSearchTable({ name: 'docs', columns: ['body'] });
    const db = new DatabaseSync(':memory:');
    for (const sql of docs.createSql()) db.exec(sql);
    const rows = [
      'Las noches de verano en la costa son cálidas y tranquilas.',
      'Die Kinder spielten den ganzen Nachmittag im Garten.',
      'The museums were closed for the whole winter.',
    ];
    rows.forEach((body, i) => {
      db.prepare(docs.insertSql()).run(...docs.insertParams(i + 1, pick(body, english), [body]));
    });
    expect(db.prepare('SELECT lang FROM docs ORDER BY rowid').all().map((r) => r.lang)).toEqual(['es', 'de', 'en']);
    const search = (q: string) =>
      db.prepare('SELECT rowid AS id FROM docs WHERE docs MATCH ?').all(docs.match(q, pick(q)) as string).map((r) => r.id);
    // Each needs a stem: noche finds noches, Kind finds Kinder, museum finds museums.
    expect(search('noche')).toEqual([1]);
    expect(search('Kind im Garten')).toEqual([2]);
    expect(search('museum')).toEqual([3]);
  });
  it('falls back for a query with no words it knows', () => {
    expect(pick('12')).toEqual(languages);
    expect(pick('')).toEqual(languages);
  });
});

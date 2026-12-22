// Languages written without spaces: how text is split, what match() asks for and the highlighter
// marks, and, fuzzed against a real FTS5 table (node:sqlite), that rows are found and marked alike.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createAnalyzer, defineSearchTable, type Languages, type MatchOptions } from '../src/index';
import type { Language } from '../src/language';
import { chinese } from '../src/languages/zh';
import { japanese } from '../src/languages/ja';
import { spanish } from '../src/languages/es';
import { thai } from '../src/languages/th';

const sample: Record<string, string[]> = JSON.parse(readFileSync(new URL('./fixtures/unspaced-sample.json', import.meta.url), 'utf8'));
const docs = defineSearchTable({ name: 'docs_fts', columns: ['body'] });
const ALL = [chinese, japanese, thai];

/** A table with these rows, and a search in it: the ids of the rows found. */
const tableOf = (rows: readonly (readonly [Language, string])[]) => {
  const db = new DatabaseSync(':memory:');
  for (const sql of docs.createSql()) db.exec(sql);
  for (const [i, [language, text]] of rows.entries()) {
    db.prepare(docs.insertSql()).run(...(docs.insertParams(i + 1, language, [text]) as (string | number | null)[]));
  }
  return (q: string, languages: Languages, options?: MatchOptions) => {
    const m = docs.match(q, languages, options);
    if (!m) return [];
    return (db.prepare('SELECT rowid AS id FROM docs_fts WHERE docs_fts MATCH ? ORDER BY rowid').all(m) as { id: number }[]).map((r) => r.id);
  };
};
const marked = (text: string, q: string, language: Language, options?: MatchOptions) =>
  docs.highlighter(q, language, options).pieces(text).filter((p) => p.hit).map((p) => p.text);

describe('splitting text into words', () => {
  it('splits Chinese, Japanese and Thai', () => {
    expect(createAnalyzer(chinese).analyzeText('北京大学是中国著名的高等学府。')).toMatch(/^zh北京 zh大学 zh是 zh中国 /);
    expect(createAnalyzer(japanese).analyzeText('東京都に')).toBe('ja東京 ja都 jaに');
    expect(createAnalyzer(thai).analyzeText('นักเรียนไปโรงเรียน')).toBe('thนักเรียน thไป thโรงเรียน');
  });

  it('splits where the script changes, and leaves other words whole', () => {
    expect(createAnalyzer(chinese).analyzeText("AC米兰 don't 2022年冬奥会")).toMatch(/^zhac zh米兰 zhdont zh2022 zh年 /);
    expect(createAnalyzer(thai).analyzeText('โทรศัพท์iPhone')).toBe('thโทรศัพท์ thiphone');
  });

  it('gives one form to a word written in several', () => {
    const ja = createAnalyzer(japanese);
    expect(ja.analyzeText('ｶﾞｽ')).toBe(ja.analyzeText('ガス'));
    expect(ja.analyzeText('ガス')).toBe(ja.analyzeText('ガス'));
    expect(ja.analyzeText('ＮＨＫの')).toBe('janhk jaの');
    expect(ja.analyzeText('葛\u{E0100}')).toBe('ja葛');
    const th = createAnalyzer(thai);
    // The vowel ำ stays one letter, as the splitter's dictionary has it, however it was typed.
    expect(th.analyzeText('ทำงาน')).toBe('thทำงาน');
    for (const typed of ['น้ำ', 'น้ํา', 'นํ้า']) expect(th.analyzeText(typed)).toBe('thน้ำ');
  });

  it('skips emoji and punctuation, and splits stretches longer than a word may be', () => {
    expect(createAnalyzer(chinese).analyzeText('❤️，。！')).toBe('');
    expect(createAnalyzer(thai).analyzeText('โรงเรียน'.repeat(60)).split(' ')).toHaveLength(60);
  });

  it('keeps letters and numbers whole that FTS5 would split in their plain form', () => {
    const zh = createAnalyzer(chinese);
    expect(zh.analyzeText('⒈ 介绍 ½杯水')).toMatch(/^zh⒈ zh介绍 zh½ zh杯/);
    for (let cp = 0x80; cp < 0x30000; cp++) {
      const ch = String.fromCodePoint(cp);
      if (/[\p{L}\p{N}]/u.test(ch) && ch.normalize('NFKC') !== ch) expect(zh.analyzeText(ch), ch).toMatch(/^[\p{L}\p{N}\p{M} ]*$/u);
    }
  });

  it('gives offsets into the text as written', () => {
    const text = 'ｶﾞｽ料金、葛\u{E0100}城市 ヿ';
    const spans = createAnalyzer(japanese).stemSpans(text);
    expect(spans.map((s) => [text.slice(s.start, s.end), s.stem])).toEqual([
      ['ｶﾞｽ', 'jaガス'],
      ['料金', 'ja料金'],
      ['葛\u{E0100}', 'ja葛'],
      ['城市', 'ja城市'],
      ['ヿ', 'jaコト'],
    ]);
    for (const language of ALL) {
      const a = createAnalyzer(language);
      for (const s of sample[language.code] as string[]) {
        expect(a.stemSpans(s).map((x) => x.stem).join(' ')).toBe(a.analyzeText(s));
        expect(a.tokenSpans(s).map((x) => s.slice(x.start, x.end))).toEqual(a.tokenSpans(s).map((x) => x.text));
      }
    }
  });

  it('gives stemSpans in languages with spaces too', () => {
    expect(createAnalyzer(spanish).stemSpans('Las noches')).toEqual([
      { stem: 'eslas', start: 0, end: 3 },
      { stem: 'esnoch', start: 4, end: 10 },
    ]);
  });

  it('says what is missing in a runtime without Intl.Segmenter', () => {
    const { Segmenter } = Intl;
    try {
      Object.defineProperty(Intl, 'Segmenter', { value: undefined, configurable: true, writable: true });
      expect(() => createAnalyzer(chinese)).toThrow('Intl.Segmenter');
    } finally {
      Object.defineProperty(Intl, 'Segmenter', { value: Segmenter, configurable: true, writable: true });
    }
  });
});

describe('searching', () => {
  const find = tableOf([
    [chinese, '我在北京大学学习。'],
    [chinese, '北京有很多大学。'],
    [chinese, 'AC米兰有哪些球员？'],
    [japanese, '東京都に住んでいます。'],
    [thai, 'นักเรียนดื่มน้ำที่โรงเรียน'],
    [spanish, 'Las noches de 北京'],
  ]);

  it('requires every word of unspaced text, or any with mode any', () => {
    expect(find('北京大学', chinese)).toEqual([1, 2]);
    expect(find('北京球员', chinese)).toEqual([]);
    expect(find('北京球员', chinese, { mode: 'any' })).toEqual([1, 2, 3]);
    expect(find('米兰', chinese)).toEqual([3]);
    expect(find('น้ำ', thai)).toEqual([5]);
  });

  it('keeps languages apart', () => {
    expect(find('東京', japanese)).toEqual([4]);
    expect(find('東京', chinese)).toEqual([]);
    expect(find('東京 OR 米兰', ALL)).toEqual([3, 4]);
  });

  it('finds a phrase only where its words are next to each other', () => {
    expect(find('"北京大学"', chinese)).toEqual([1]);
    expect(find('"大学北京"', chinese)).toEqual([]);
  });

  it('excludes only rows that have all the words together', () => {
    expect(find('大学 -北京大学', chinese)).toEqual([2]);
  });

  it('finds a word as it is typed', () => {
    for (const typed of ['นัก', 'นักเ', 'นักเรี', 'นักเรีย', 'นักเรียน']) expect(find(typed, thai, { prefix: true }), typed).toEqual([5]);
    // The last letter alone would be too short a prefix, so it waits for the next one.
    expect(find('北京大', chinese, { prefix: true })).toEqual([1, 2]);
    expect(docs.match('北京大', chinese, { prefix: true })).not.toContain('"zh大"');
  });

  it('counts the words in unspaced text toward maxWords', () => {
    const m = docs.match('北京大学学习历史', chinese, { maxWords: 2 }) as string;
    expect(m).toContain('"zh北京" AND "zh大学"');
    expect(m).not.toContain('zh学习');
    expect(docs.match('北京 -北京大学', chinese, { maxWords: 2 })).not.toContain('NOT');
    expect(docs.match('东'.repeat(1000), chinese)?.match(/"zh/g)?.length).toBeLessThanOrEqual(32);
  });

  it('leaves stop words out of unspaced text, unless there is nothing else', () => {
    const options = { stopWords: new Set(['の', 'は']) };
    expect(docs.match('東京の大学', japanese, options)).toContain('("ja東京" AND "ja大学")');
    expect(docs.match('は', japanese, options)).toContain('"jaは"');
    expect(docs.match('東京 のは', japanese, options)).not.toContain('AND');
    expect(docs.match('"東京の"', japanese, options)).toContain('の"');
  });

  it('never looks for the language tag alone', () => {
    for (const tail of ['北京', '北', '北京大']) {
      expect(docs.match('a'.repeat(254) + tail, chinese, { prefix: true })).not.toContain('"zh"');
    }
  });

  it('reads stop words however they are typed', () => {
    const options = { stopWords: new Set(['ทำ', 'the']) };
    for (const typed of ['ทำที่บ้าน', 'ท\u0E4D\u0E32ที่บ้าน']) {
      const stems = docs.match(typed, thai, options)?.split('body_stem')[1];
      expect(stems, typed).toContain('thบ้าน');
      expect(stems, typed).not.toContain('thทำ');
    }
    expect(docs.match('ＴＨＥ北京', chinese, options)).not.toContain('zhthe');
    // Too long to be a word, but not a stop word: still required.
    expect(docs.match(`${'b'.repeat(256)} 北京`, chinese, options)).toContain('AND');
  });

  it('cuts a phrase at maxWords in the text and the stems alike', () => {
    const m = docs.match('北京大学学习历史 "a b c d e"', chinese, { maxWords: 6 });
    expect(m).toContain('({body} : "a b" OR {body_stem} : ("zha zhb"))');
  });

  it('leaves queries in languages with spaces as they were', () => {
    expect(docs.match('noches "de verano"', spanish)).toBe(
      '({body} : "noches" OR {body_stem} : ("esnoch")) AND ({body} : "de verano")',
    );
  });
});

describe('highlighting', () => {
  it('marks the words found, joined where they touch', () => {
    expect(marked('我在北京大学学习，北京很大', '北京大学', chinese)).toEqual(['北京大学', '北京']);
    expect(marked('我在北京大学学习，大学北京', '"北京大学"', chinese)).toEqual(['北京大学']);
    expect(marked('ｶﾞｽ料金が高い', 'ガス', japanese)).toEqual(['ｶﾞｽ']);
  });

  it('marks the word being typed, not the sentence around it', () => {
    expect(marked('นักเรียนไปโรงเรียน', 'นักเรี', thai, { prefix: true })).toEqual(['นักเรียน']);
    expect(docs.highlighter('นักเรี', null, { prefix: true }).ranges('นักเรียนไป')).toEqual([{ start: 0, end: 6 }]);
  });

  it('marks what was typed in decomposed text too', () => {
    const nfd = 'がくせい'.normalize('NFD');
    expect(marked(nfd, 'がくせ', japanese, { prefix: true }).join('').normalize('NFC')).toMatch(/^がくせ/);
    expect(marked('café北京大学'.normalize('NFD'), 'café北', spanish, { prefix: true })).toEqual(['café北'.normalize('NFD')]);
  });

  it('cuts snippets between words', () => {
    const text = `${'我在上海学习历史'.repeat(40)}北京${'他喜欢喝茶和咖啡'.repeat(40)}`;
    const pieces = docs.highlighter('北京', chinese).snippet(text, undefined, { maxLength: 60 });
    expect(pieces.filter((p) => p.hit).map((p) => p.text)).toEqual(['北京']);
    const body = pieces.slice(1, -1).map((p) => p.text).join('');
    expect(body.length).toBeLessThanOrEqual(60);
    const a = createAnalyzer(chinese);
    const edges = new Set(a.tokenSpans(text).flatMap((s) => [s.start, s.end]));
    expect(edges.has(text.indexOf(body)) && edges.has(text.indexOf(body) + body.length)).toBe(true);
  });
});

describe('fuzzed against FTS5', () => {
  let seed = 5;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)] as T;
  const cut = (text: string) => {
    const letters = [...text];
    const from = Math.floor(random() * letters.length);
    return letters.slice(from, from + 1 + Math.floor(random() * 8)).join('');
  };
  const rows = Array.from({ length: 200 }, () => {
    const language = pick(ALL);
    const texts = sample[language.code] as string[];
    return [language, Array.from({ length: 1 + Math.floor(random() * 2) }, () => pick(texts)).join(pick(['', ' ', '、', 'ABC']))] as const;
  });
  const find = tableOf(rows);
  const everyText = ALL.flatMap((l) => sample[l.code] as string[]);

  it('marks something in a row exactly when match() finds it', () => {
    const failures: string[] = [];
    let found = 0;
    for (let i = 0; i < 600; i++) {
      const piece = cut(pick(everyText)).replace(/["”“-]/g, '');
      const [q, options]: [string, MatchOptions] = pick([
        [piece, { mode: 'any' }],
        [`"${piece}"`, {}],
        [piece, { mode: 'any', prefix: true }],
        [`"${piece}`, { prefix: true }],
      ]);
      const ids = new Set(find(q, ALL, options));
      found += ids.size;
      const marks = docs.highlighter(q, ALL, options);
      for (const [j, [language, text]] of rows.entries()) {
        const hit = marks.ranges(text, language).length > 0;
        if (hit !== ids.has(j + 1)) failures.push(`${q} ${JSON.stringify(options)} on "${text}": FTS5 ${ids.has(j + 1)}, marked ${hit}`);
      }
    }
    expect(failures.slice(0, 5)).toEqual([]);
    expect(found).toBeGreaterThan(3000);
  }, 60_000);

  it('never gives FTS5 a query it rejects', () => {
    const junk = ['⒈', '½', '⑴', 'a'.repeat(250), '"', '-', ' OR ', '*', 'ー', '゙', '️', 'ﾞ', 'ํา', '\u0000', '(', '，', 'ๆ', '々', 'noche', "'"];
    for (let i = 0; i < 2000; i++) {
      const q = Array.from({ length: 1 + Math.floor(random() * 5) }, () => (random() < 0.5 ? pick(junk) : cut(pick(everyText)))).join('');
      const options: MatchOptions = { mode: pick(['all', 'any'] as const), prefix: random() < 0.5, maxWords: pick([1, 3, 32]), stopWords: new Set(['の', '的']) };
      expect(() => find(q, [...ALL, spanish], options), JSON.stringify([q, options])).not.toThrow();
    }
  }, 60_000);
});

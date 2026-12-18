// Checks the shortcut in run.mjs: for real questions, the top 100 under weights (5,1,0,0) from the
// combined query must equal the top 100 of a separate exact-only query.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { createAnalyzer, findLanguage } from '../../dist/index.js';
import { languages } from '../../dist/all.js';
const ROOT = `${process.env.MIRACL_WORK ?? new URL('work', import.meta.url).pathname}/`;
const L = process.argv[2], N = Number(process.argv[3] ?? 10);
const language = findLanguage(L, languages);
const an = createAnalyzer(language);
const wordRe = /[\p{L}\p{N}\p{M}]+(?:['’][\p{L}\p{N}\p{M}]+)*/gu;
const db = new DatabaseSync(`${ROOT}db/${L}.db`, { readOnly: true });
const quote = (t) => `"${t.replaceAll('"', '""')}"`;
const topics = fs.readFileSync(`${ROOT}data/${L}/topics-dev.tsv`, 'utf8').split('\n').filter(Boolean).slice(0, N).map((l) => l.split('\t'));
let same = 0, total = 0;
for (const [, text] of topics) {
  // As run.mjs: whole stretches of text in a language written without spaces.
  const exact = [...new Set(language.createSplitter ? text.match(wordRe) : an.tokenSpans(text).map((s) => s.text))].map(quote).join(' OR ');
  const stems = an.analyzeQuery(text).map(quote).join(' OR ');
  const sep = db.prepare('SELECT rowid, bm25(docs, 5, 1, 0, 0) s FROM docs WHERE docs MATCH ? ORDER BY s LIMIT 100').all(`{title body} : (${exact})`);
  const comb = db.prepare('SELECT rowid, bm25(docs, 5, 1, 0, 0) s FROM docs WHERE docs MATCH ?').all(`({title body} : (${exact})) OR ({title_stem body_stem} : (${stems}))`).filter((r) => r.s < 0).sort((a, b) => a.s - b.s).slice(0, 100);
  // Compare scores, not ids: ties may order differently.
  const eq = sep.length === comb.length && sep.every((r, i) => Math.abs(r.s - comb[i].s) < 1e-9);
  total++; if (eq) same++; else console.log('differs:', text, sep.slice(0, 3), comb.slice(0, 3));
}
console.log(`${same} of ${total} questions: identical top-100 scores`);

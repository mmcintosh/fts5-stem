// The built package on Node, Bun and Deno: load it, analyze text in several scripts, and search
// it with the runtime's own SQLite FTS5. Run after `pnpm build`:
//   node test/runtimes/smoke.mjs | bun test/runtimes/smoke.mjs | deno run -A test/runtimes/smoke.mjs
//   node test/runtimes/smoke.mjs better-sqlite3
// Each runtime brings its own Unicode data (ICU) and SQLite build, which is what this checks. The
// package's helpers then run the same checks as in D1 and Durable Objects (worker.mjs).
import { ANALYZER_VERSION, createAnalyzer, findLanguage } from '../../dist/index.js';
import { languages } from '../../dist/all.js';
import { spanish } from '../../dist/languages/es.js';
import { expectations } from './expect.mjs';
import { check as checkHelpers } from './worker.mjs';

const driver = globalThis.Deno ? Deno.args[0] : process.argv[2];
const runtime = `${globalThis.Bun ? `bun ${Bun.version}` : globalThis.Deno ? `deno ${Deno.version.deno}` : `node ${process.version}`}${driver ? ` with ${driver}` : ''}`;
let failed = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};
const analyzer = (tag) => createAnalyzer(findLanguage(tag, languages));

check('languages', languages.length, 35);
check('Spanish stems, tagged', createAnalyzer(spanish).analyzeText('Las noches de verano'), 'eslas esnoch esde esveran');
check('Turkish dotted and dotless I (ICU)', analyzer('tr').analyzeText('IŞIK'), analyzer('tr').analyzeText('ışık'));
check('Hindi word kept whole (Unicode marks)', analyzer('hi').analyzeText('किताबें').split(' ').length, 1);
check('Persian joiner kept for the stemmer', analyzer('fa').analyzeText('آئین‌ها'), 'faآیین');
check('analyzer version', ANALYZER_VERSION.endsWith('+snowball-3.2.1'), true);

// FTS5 in the runtime's SQLite: each stem must be one token, and a stemmed query must match.
// Each driver as one interface: exec, run, and all (rows as objects, [] for a statement without).
async function openDb() {
  if (driver === 'better-sqlite3') {
    const { default: Database } = await import('better-sqlite3');
    const db = new Database(':memory:');
    const all = (sql, ...a) => {
      const stmt = db.prepare(sql);
      if (stmt.reader) return stmt.all(...a);
      stmt.run(...a);
      return [];
    };
    return { exec: (sql) => db.exec(sql), run: (sql, ...a) => db.prepare(sql).run(...a), all };
  }
  if (driver) throw new Error(`unknown driver ${driver}`);
  if (globalThis.Bun) {
    const { Database } = await import('bun:sqlite');
    const db = new Database(':memory:');
    return { exec: (sql) => db.exec(sql), run: (sql, ...a) => db.query(sql).run(...a), all: (sql, ...a) => db.query(sql).all(...a) };
  }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  return { exec: (sql) => db.exec(sql), run: (sql, ...a) => db.prepare(sql).run(...a), all: (sql, ...a) => db.prepare(sql).all(...a) };
}
const db = await openDb();
db.exec("CREATE VIRTUAL TABLE t USING fts5(body, body_stem, tokenize = 'unicode61 remove_diacritics 2')");
db.exec("CREATE VIRTUAL TABLE v USING fts5vocab(t, 'row')");
const rows = [
  ['es', 'Las noches de verano son largas'],
  ['fa', 'آئین‌ها و قوانین'],
  ['de', 'Die Nächte im Sommer'],
];
for (const [code, text] of rows) db.run('INSERT INTO t VALUES (?, ?)', text, analyzer(code).analyzeText(text));
const stems = rows.flatMap(([code, text]) => analyzer(code).analyzeText(text).split(' '));
const indexed = new Set(db.all('SELECT term FROM v').map((r) => r.term));
check('every stem is one FTS5 token', stems.filter((s) => !indexed.has(s.toLowerCase())), []);
const match = (code, q) => db.all('SELECT body FROM t WHERE body_stem MATCH ?', analyzer(code).analyzeQuery(q).map((s) => `"${s}"`).join(' OR ')).map((r) => r.body);
check('Spanish query matches Spanish row only', match('es', 'noche'), ['Las noches de verano son largas']);
check('German query does not match Spanish stems', match('de', 'noche'), []);

// The package's helpers, in a fresh database: the checks D1 and Durable Objects run.
const helpers = await openDb();
const batch = (list) => {
  helpers.exec('BEGIN');
  for (const { sql, params } of list) helpers.run(sql, ...params);
  helpers.exec('COMMIT');
};
const got = await checkHelpers(async (sql, ...args) => helpers.all(sql, ...args), batch);
for (const [name, value, want] of expectations(got)) check(`helpers: ${name}`, value, want);

console.log(`${runtime}: ${failed ? `${failed} FAILED` : 'all passed'}`);
if (failed) throw new Error(`${failed} checks failed`);

// A search over Wikipedia passages in Spanish, French and Hindi, on Cloudflare D1, using the
// package as an application would. Also runs the package's runtime checks against real D1.
//
//   GET  /                  the search page
//   GET  /api/search        ?q=…&lang=es|fr|hi|all&mode=all|any&stop=1|0&prefix=1|0&fix=1|0
//                           (stop words left out, default 1; the last word as a prefix, default 0;
//                           typos corrected, default 1)
//   GET  /api/status        passages per language, words in the word list, and whether the index is current
//   GET  /api/examples      sample questions (from MIRACL) for the page
//   POST /api/load          (admin) passages and sample questions, from load.mjs
//   POST /api/words         (admin) fill the word list again from the passages, after a load
//   POST /api/check         (admin) the runtime checks, from check.mjs
//   POST /api/rebuild       (admin) rebuild the stems in place when /api/status says 'stems'
import { ANALYZER_VERSION, d1Runner, defineSearchTable, defineWordList, findLanguage } from 'fts5-stem';
import { spanish } from 'fts5-stem/es';
import { french } from 'fts5-stem/fr';
import { hindi } from 'fts5-stem/hi';
import { frenchStopWords, hindiStopWords, spanishStopWords } from 'fts5-stem/stopwords';
import { hashes } from '../../../test/runtimes/hashes.mjs';
import { check, reset } from '../../../test/runtimes/worker.mjs';
import { page } from './page.js';

const LANGUAGES = [spanish, french, hindi];
const STOP_WORDS = { es: spanishStopWords, fr: frenchStopWords, hi: hindiStopWords };
STOP_WORDS.all = new Set(Object.values(STOP_WORDS).flatMap((s) => [...s]));
const passages = defineSearchTable({ name: 'passages_fts', columns: ['title', 'body'] });
const words = defineWordList(passages);
const EXAMPLES_SQL = 'CREATE TABLE IF NOT EXISTS examples (lang TEXT NOT NULL, question TEXT NOT NULL)';
const RESULTS = 10;
const SNIPPET = 280;

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

/** The admin token, compared in constant time. No token set: admin endpoints are off. */
async function isAdmin(request, env) {
  if (!env.ADMIN_TOKEN) return false;
  const given = (request.headers.get('authorization') ?? '').replace(/^Bearer /, '');
  const [a, b] = await Promise.all([given, env.ADMIN_TOKEN].map((t) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))));
  return crypto.subtle.timingSafeEqual(a, b);
}

/** Creates the tables, if they don't exist. */
async function setUp(db) {
  await db.batch([...passages.createSql(), ...words.createSql(), EXAMPLES_SQL].map((sql) => db.prepare(sql)));
}

/** d1Runner(), also adding up D1's time and the rows it read, to show them. An application needs only d1Runner(). */
function meteredRunner(db) {
  const cost = { ms: 0, rowsRead: 0 };
  const all = async (sql, params) => {
    const { results, meta } = await db.prepare(sql).bind(...params).all();
    cost.ms += meta.duration;
    cost.rowsRead += meta.rows_read;
    return results;
  };
  return { cost, runner: { ...d1Runner(db), all } };
}

async function search(url, env) {
  const typed = (url.searchParams.get('q') ?? '').slice(0, 500);
  const code = url.searchParams.get('lang') ?? 'all';
  const mode = url.searchParams.get('mode') === 'any' ? 'any' : 'all';
  const stop = url.searchParams.get('stop') !== '0';
  const prefix = url.searchParams.get('prefix') === '1';
  const languages = code === 'all' ? LANGUAGES : [findLanguage(code, LANGUAGES)].filter(Boolean);
  if (!languages.length) return json({ error: `unknown language "${code}"` }, 400);
  const options = { mode, prefix, ...(stop && { stopWords: STOP_WORDS[code] }) };
  const { runner, cost } = meteredRunner(env.DB);
  const fix = url.searchParams.get('fix') !== '0';
  const { query: q, corrections } = fix ? await words.correct(runner, typed, languages, options) : { query: typed, corrections: [] };
  const match = passages.match(q, languages, options);
  if (!match) return json({ typed, q, corrections, match: null, results: [] });
  const marks = passages.highlighter(q, languages, options);
  const { results, meta } = await env.DB.prepare(
    `SELECT rowid AS id, title, body, lang FROM passages_fts WHERE ${passages.matchSql()} ORDER BY ${passages.orderBySql({ weights: { title: 2 } })} LIMIT ${RESULTS}`,
  )
    .bind(match)
    .all();
  return json({
    typed,
    q,
    corrections,
    correcting: cost,
    match,
    ms: meta.duration,
    rowsRead: meta.rows_read,
    results: results.map((r) => {
      // The page puts the pieces in the DOM as text, so nothing here is HTML.
      const row = findLanguage(r.lang, LANGUAGES) ?? null;
      const asPairs = (pieces) => pieces.map((p) => [p.text, p.hit]);
      return {
        id: r.id,
        lang: r.lang,
        title: asPairs(marks.pieces(r.title, row)),
        body: asPairs(marks.snippet(r.body, row, { maxLength: SNIPPET })),
      };
    }),
  });
}

async function status(env) {
  await setUp(env.DB);
  const [counts, listed, stored] = await env.DB.batch([
    env.DB.prepare('SELECT lang, count(*) AS n FROM passages_fts GROUP BY lang'),
    env.DB.prepare(`SELECT count(*) AS n FROM ${words.name}`),
    env.DB.prepare(passages.readFingerprintSql().sql).bind(...passages.readFingerprintSql().params),
  ]);
  const value = stored.results[0]?.value;
  return json({
    analyzer: ANALYZER_VERSION,
    passages: Object.fromEntries(counts.results.map((r) => [r.lang, r.n])),
    words: listed.results[0].n,
    index: value === undefined ? 'empty' : passages.status(value),
  });
}

/** { lang, rows: [{ id, title, body }], examples?: [question] }. Replaces rows with the same ids. */
async function load(request, env) {
  const { lang, rows = [], examples = [] } = await request.json();
  const language = findLanguage(lang, LANGUAGES);
  if (!language) return json({ error: `unknown language "${lang}"` }, 400);
  await setUp(env.DB);
  const statements = [];
  if (rows.length) {
    statements.push(env.DB.prepare(`DELETE FROM passages_fts WHERE rowid IN (${rows.map(() => '?').join(',')})`).bind(...rows.map((r) => r.id)));
    for (const r of rows) statements.push(env.DB.prepare(passages.insertSql()).bind(...passages.insertParams(r.id, language, [r.title, r.body])));
  }
  if (examples.length) {
    statements.push(env.DB.prepare('DELETE FROM examples WHERE lang = ?').bind(language.code));
    for (const e of examples) statements.push(env.DB.prepare('INSERT INTO examples (lang, question) VALUES (?, ?)').bind(language.code, e));
  }
  statements.push(env.DB.prepare(passages.writeFingerprintSql().sql).bind(...passages.writeFingerprintSql().params));
  await env.DB.batch(statements);
  return json({ loaded: rows.length, examples: examples.length });
}

/** Fills the word list again. It doesn't follow the passages by itself. */
async function refreshWords(env) {
  await setUp(env.DB);
  const started = Date.now();
  await words.refresh(d1Runner(env.DB));
  const { n } = await env.DB.prepare(`SELECT count(*) AS n FROM ${words.name}`).first();
  return json({ words: n, seconds: (Date.now() - started) / 1000 });
}

/** Recomputes every passage's stems with this analyzer, in place, as an application would after an upgrade. */
async function rebuild(env) {
  const started = Date.now();
  const { rows } = await passages.rebuildStems(d1Runner(env.DB), { languages: LANGUAGES, restart: true });
  return json({ rebuilt: rows, seconds: (Date.now() - started) / 1000, analyzer: ANALYZER_VERSION });
}

/** The runtime checks of test/runtimes/worker.mjs, on their own tables in this database. */
async function runChecks(env) {
  const sql = async (q, ...args) => (await env.DB.prepare(q).bind(...args).all()).results;
  await reset(sql);
  const d1 = await check(sql, d1Runner(env.DB));
  await reset(sql);
  return json({ analyzer: ANALYZER_VERSION, hashes: hashes(), d1 });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (request.method === 'GET') {
        if (url.pathname === '/') return new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8' } });
        if (url.pathname === '/api/search') return await search(url, env);
        if (url.pathname === '/api/status') return await status(env);
        if (url.pathname === '/api/examples') {
          await setUp(env.DB);
          return json((await env.DB.prepare('SELECT lang, question FROM examples ORDER BY rowid').all()).results);
        }
      }
      const admin = { '/api/load': () => load(request, env), '/api/words': () => refreshWords(env), '/api/check': () => runChecks(env), '/api/rebuild': () => rebuild(env) };
      if (request.method === 'POST' && Object.hasOwn(admin, url.pathname)) {
        if (!(await isAdmin(request, env))) return json({ error: 'not allowed' }, 403);
        return await admin[url.pathname]();
      }
      return json({ error: 'not found' }, 404);
    } catch (error) {
      console.error(error);
      return json({ error: String(error?.message ?? error) }, 500);
    }
  },
};

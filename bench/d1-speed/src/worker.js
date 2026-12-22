// The D1 speed test's Worker: searches a large MIRACL index on D1 as an application would, and
// returns D1's own timing and rows read. Admin only: every request needs the ADMIN_TOKEN secret.
//
//   POST /api/query    { q, mode: 'all'|'any'|'all-then-any', stop: bool, prefix: bool }
//                      → { match, ms (D1's SQL time), rowsRead, region, queries, results: [rowid] }
//                      all-then-any runs all words, then any word when that found fewer than 10;
//                      ms and rowsRead are then the two queries' sums.
//   POST /api/correct  { q } → { query, corrections, ms, rowsRead, region, queries }: correct(), with
//                      stop words left out
//   POST /api/words    { fresh: bool } creates the word list and fills it, or brings it up to date
//                      → { words, seconds, queries: [{ ms, rowsRead, rowsWritten }] }
//   GET  /api/status   passages, and whether the index is current
import { ANALYZER_VERSION, d1Runner } from 'fts5-stem';
import { spanish } from 'fts5-stem/es';
import { spanishStopWords } from 'fts5-stem/stopwords';
import { passages, words } from './table.js';

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

/** The admin token, compared in constant time. No token set: everything is off. */
async function isAdmin(request, env) {
  if (!env.ADMIN_TOKEN) return false;
  const given = (request.headers.get('authorization') ?? '').replace(/^Bearer /, '');
  const [a, b] = await Promise.all([given, env.ADMIN_TOKEN].map((t) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))));
  return crypto.subtle.timingSafeEqual(a, b);
}

const PAGE = 10;

async function search(env, q, mode, stop, prefix) {
  const match = passages.match(q, spanish, { mode, prefix, ...(stop && { stopWords: spanishStopWords }) });
  if (!match) return { match: null, ms: 0, rowsRead: 0, results: [] };
  const { results, meta } = await env.DB.prepare(
    `SELECT rowid FROM passages_fts WHERE passages_fts MATCH ? ORDER BY ${passages.rank({ weights: { title: 2 } })} LIMIT ${PAGE}`,
  )
    .bind(match)
    .all();
  return { match, ms: meta.duration, rowsRead: meta.rows_read, region: meta.served_by_region ?? null, results: results.map((r) => r.rowid) };
}

async function query(request, env) {
  const { q = '', mode = 'all', stop = false, prefix = false } = await request.json();
  if (mode !== 'all-then-any') return json({ ...(await search(env, q, mode, stop, prefix)), queries: 1 });
  const all = await search(env, q, 'all', stop, prefix);
  if (all.results.length >= PAGE || !all.match) return json({ ...all, queries: 1 });
  const any = await search(env, q, 'any', stop, prefix);
  const seen = new Set(all.results);
  return json({
    match: any.match,
    ms: all.ms + any.ms,
    rowsRead: all.rowsRead + any.rowsRead,
    region: any.region,
    queries: 2,
    results: [...all.results, ...any.results.filter((id) => !seen.has(id))].slice(0, PAGE),
  });
}

async function correct(request, env) {
  const { q = '' } = await request.json();
  const cost = { ms: 0, rowsRead: 0, region: null, queries: 0 };
  const runner = {
    ...d1Runner(env.DB),
    all: async (sql, params) => {
      const { results, meta } = await env.DB.prepare(sql).bind(...params).all();
      cost.ms += meta.duration;
      cost.rowsRead += meta.rows_read;
      cost.region = meta.served_by_region ?? null;
      cost.queries++;
      return results;
    },
  };
  return json({ ...(await words.correct(runner, q, spanish, { stopWords: spanishStopWords })), ...cost });
}

/** Brings the word list up to date; with { fresh: true }, makes it again from nothing. */
async function fillWords(request, env) {
  const { fresh = false } = await request.json().catch(() => ({}));
  const started = Date.now();
  await env.DB.batch([...(fresh ? words.dropSql() : []), ...words.createSql()].map((sql) => env.DB.prepare(sql)));
  const queries = [];
  const note = (metas) => {
    const sum = (key) => metas.reduce((n, meta) => n + meta[key], 0);
    queries.push({ ms: sum('duration'), rowsRead: sum('rows_read'), rowsWritten: sum('rows_written') });
  };
  const runner = {
    ...d1Runner(env.DB),
    all: async (sql, params) => {
      const { results, meta } = await env.DB.prepare(sql).bind(...params).all();
      note([meta]);
      return results;
    },
    batch: async (list) => note((await env.DB.batch(list.map((s) => env.DB.prepare(s.sql).bind(...s.params)))).map((r) => r.meta)),
  };
  const error = await words.refresh(runner).then(() => null, (e) => String(e?.message ?? e));
  const n = await env.DB.prepare(`SELECT count(*) AS n FROM ${words.name}`).first('n').catch(() => null);
  return json({ ...(error && { error }), words: n, seconds: (Date.now() - started) / 1000, queries });
}

async function status(env) {
  const [count, stored] = await env.DB.batch([
    env.DB.prepare('SELECT count(*) AS n FROM passages_fts'),
    env.DB.prepare(passages.readFingerprintSql().sql).bind(...passages.readFingerprintSql().params),
  ]);
  const value = stored.results[0]?.value;
  return json({ analyzer: ANALYZER_VERSION, passages: count.results[0]?.n, index: value === undefined ? 'empty' : passages.status(value) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (!(await isAdmin(request, env))) return json({ error: 'not allowed' }, 403);
      if (request.method === 'POST' && url.pathname === '/api/query') return await query(request, env);
      if (request.method === 'POST' && url.pathname === '/api/correct') return await correct(request, env);
      if (request.method === 'POST' && url.pathname === '/api/words') return await fillWords(request, env);
      if (request.method === 'GET' && url.pathname === '/api/status') return await status(env);
      return json({ error: 'not found' }, 404);
    } catch (error) {
      console.error(error);
      return json({ error: String(error?.message ?? error) }, 500);
    }
  },
};

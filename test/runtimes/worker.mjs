// Runs in workerd (Miniflare): the analyzer's fingerprints, and stems indexed and matched in D1
// and in a Durable Object's SQLite, with the tokenizer the README documents.
import {
  createAnalyzer,
  d1Runner,
  defineSearchTable,
  defineWordList,
  durableObjectRunner,
  findLanguage,
  META_TABLE,
  TOKENIZER,
} from '../../dist/index.js';
import { languages } from '../../dist/all.js';
import { hashes } from './hashes.mjs';

const ROWS = [
  ['es', 'Las noches de verano son largas'],
  ['hi', 'मैंने किताबें पढ़ीं'],
  ['fa', 'آئین\u200Cها و قوانین'],
  ['de', 'Die Nächte im Sommer'],
];
const lang = (code) => findLanguage(code, languages);
const docs = defineSearchTable({ name: 'docs_fts', columns: ['body'] });
// A table created the way a migration creates it (migrationSql).
const migrated = defineSearchTable({ name: 'migrated_fts', columns: ['body'] });
const words = defineWordList(docs);

/**
 * The checks, given a function that runs SQL and returns rows, and the package's runner for the
 * same database. Uses the package's helpers. Expects an empty database (see reset).
 */
export async function check(sql, runner) {
  const [metaSql, tableSql] = docs.createSql();
  await sql(metaSql);
  const stale = await sql(docs.readFingerprint().sql, ...docs.readFingerprint().params);
  await sql(tableSql);
  await sql(`CREATE VIRTUAL TABLE v USING fts5vocab(${docs.name}, 'row')`);
  for (const [i, [code, text]] of ROWS.entries()) await sql(docs.insertSql(), ...docs.insertParams(i + 1, lang(code), [text]));
  await sql(docs.writeFingerprint().sql, ...docs.writeFingerprint().params);
  const read = async () => (await sql(docs.readFingerprint().sql, ...docs.readFingerprint().params))[0]?.value;
  const stored = await read();
  // An analyzer upgrade: an older fingerprint and stems that no longer match. Detected, then rebuilt.
  await sql(`UPDATE ${META_TABLE} SET value = ? WHERE name = ?`, JSON.stringify({ ...JSON.parse(stored), analyzer: 'old' }), docs.name);
  await sql("UPDATE docs_fts SET body_stem = ''");
  const upgraded = docs.status(await read());
  const { status: found, rows: rebuilt } = await docs.upgrade(runner, { languages, batchSize: 3 });
  const afterRebuild = docs.status(await read());
  for (const statement of migrated.migrationSql()) await sql(statement);
  const migration = await migrated.upgrade(runner, { languages });
  const terms = new Set((await sql('SELECT term FROM v')).map((r) => r.term));
  const stems = ROWS.flatMap(([code, text]) => createAnalyzer(lang(code)).analyzeText(text).split(' '));
  const match = async (code, q, options) => {
    const m = docs.match(q, lang(code), options);
    return m ? (await sql(`SELECT body FROM docs_fts WHERE docs_fts MATCH ? ORDER BY ${docs.rank()}`, m)).map((r) => r.body) : [];
  };
  for (const statement of words.createSql()) await sql(statement);
  await words.refresh(runner);
  await words.refresh(runner); // again, over a filled list
  // Six words not in the table: more than D1 joins in one query.
  const corrected = await words.correct(runner, 'nohces verrano largsa xxxxxx yyyyyy किताबेें', [lang('es'), lang('hi')], { maxCorrections: 6 });
  const typo = await words.correct(runner, 'sommre', lang('de'));
  return {
    tokenizer: TOKENIZER,
    corrected: [corrected.query, typo.query, await match('de', 'sommre'), await match('de', typo.query)],
    staleBefore: docs.isStale(stale[0]?.value),
    staleAfter: docs.isStale(stored),
    rebuild: [upgraded, found, rebuilt, afterRebuild],
    migration,
    split: stems.filter((s) => !terms.has(s)),
    spanish: await match('es', 'noche'),
    hindi: await match('hi', 'किताब'),
    german: await match('de', 'veranos'),
    // FTS5 operators in the input are plain words (and a stray OR or -" is ignored): in "any" mode
    // the row with noche still matches.
    hostile: await match('es', 'OR noche NEAR( *:^ {body} -"', { mode: 'any' }),
    // The highlighter marks what the query matched, through stems and accents.
    highlight: [
      ['es', 'nochés', 'Las noches de verano son largas'],
      ['hi', 'किताब', 'मैंने किताबें पढ़ीं'],
    ].flatMap(([code, q, text]) => docs.highlighter(q, lang(code)).pieces(text).filter((p) => p.hit).map((p) => p.text)),
  };
}

/** Removes what check() creates, so it can run again on a database that is kept (real D1). */
export async function reset(sql) {
  await sql(docs.createSql()[0]);
  await sql('DROP TABLE IF EXISTS v');
  for (const statement of words.dropSql()) await sql(statement);
  for (const table of [docs, migrated]) {
    await sql(table.dropSql());
    await sql(`DELETE FROM ${META_TABLE} WHERE name = ?`, table.name);
  }
}

export class Search {
  constructor(state) {
    this.storage = state.storage;
  }
  async fetch() {
    const sql = async (q, ...args) => this.storage.sql.exec(q, ...args).toArray();
    return Response.json(await check(sql, durableObjectRunner(this.storage)));
  }
}

export default {
  async fetch(_request, env) {
    const d1 = await check(async (q, ...args) => (await env.DB.prepare(q).bind(...args).all()).results, d1Runner(env.DB));
    const stub = env.SEARCH.get(env.SEARCH.idFromName('smoke'));
    const durableObject = await (await stub.fetch('http://do/')).json();
    return Response.json({ hashes: hashes(), d1, durableObject });
  },
};

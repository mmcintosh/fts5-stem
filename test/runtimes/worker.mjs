// Runs in workerd (Miniflare): the analyzer's fingerprints, and stems indexed and matched in D1
// and in a Durable Object's SQLite, with the tokenizer the README documents.
import {
  createAnalyzer,
  d1Runner,
  defineSearchTable,
  defineSynonyms,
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
// Languages written without spaces, split into words by the runtime's Intl.Segmenter.
const UNSPACED = [
  ['zh', 'AC米兰有哪些球员？北京大学在北京。'],
  ['ja', '東京都に住んでいます。1927年に開業した。'],
  ['th', 'นักเรียนดื่มน้ำที่โรงเรียน'],
];
const unspaced = defineSearchTable({ name: 'unspaced_fts', columns: ['body'] });
const words = defineWordList(docs);
const synonyms = defineSynonyms(lang('es'), ['noche, velada', 'noches de verano, estío']);

/**
 * The checks, given a function that runs SQL and returns rows, and the package's runner for the
 * same database. Uses the package's helpers. Expects an empty database (see reset).
 */
export async function check(sql, runner) {
  const [metaSql, tableSql] = docs.createSql();
  await sql(metaSql);
  const stale = await sql(docs.readFingerprintSql().sql, ...docs.readFingerprintSql().params);
  await sql(tableSql);
  await sql(`CREATE VIRTUAL TABLE v USING fts5vocab(${docs.name}, 'row')`);
  for (const [i, [code, text]] of ROWS.entries()) await sql(docs.insertSql(), ...docs.insertParams(i + 1, lang(code), [text]));
  await sql(docs.writeFingerprintSql().sql, ...docs.writeFingerprintSql().params);
  const read = async () => (await sql(docs.readFingerprintSql().sql, ...docs.readFingerprintSql().params))[0]?.value;
  const stored = await read();
  // An analyzer upgrade: an older fingerprint and stems that no longer match. Detected, then rebuilt.
  await sql(`UPDATE ${META_TABLE} SET value = ? WHERE name = ?`, JSON.stringify({ ...JSON.parse(stored), analyzer: 'old' }), docs.name);
  await sql("UPDATE docs_fts SET body_stem = ''");
  const upgraded = docs.status(await read());
  // In two calls: the second goes on from where the first stopped.
  const first = await docs.upgrade(runner, { languages, batchSize: 3, maxRows: 4 });
  const halfway = docs.status(await read());
  const second = await docs.upgrade(runner, { languages, batchSize: 3 });
  const found = first.more && halfway === 'stems' && !second.more ? second.status : 'not resumed';
  const rebuilt = first.rows + second.rows;
  const afterRebuild = docs.status(await read());
  for (const statement of migrated.migrationSql()) await sql(statement);
  const migration = await migrated.upgrade(runner, { languages });
  const terms = new Set((await sql('SELECT term FROM v')).map((r) => r.term));
  const stems = ROWS.flatMap(([code, text]) => createAnalyzer(lang(code)).analyzeText(text).split(' '));
  const match = async (code, q, options) => {
    const m = docs.match(q, lang(code), options);
    return m ? (await sql(`SELECT body FROM docs_fts WHERE docs_fts MATCH ? ORDER BY ${docs.rank()}`, m)).map((r) => r.body) : [];
  };
  // A row inserted again replaces the one there, and deleteSql() removes it: in the migrated table,
  // which is empty.
  const inMigrated = async (q) => (await sql(`SELECT body FROM migrated_fts WHERE ${migrated.matchSql()}`, migrated.match(q, lang('es')))).map((r) => r.body);
  await sql(migrated.insertSql(), ...migrated.insertParams(1, lang('es'), ['Las noches de verano']));
  await sql(migrated.insertSql(), ...migrated.insertParams(1, lang('es'), ['Una playa larga']));
  const replaced = [await inMigrated('noche'), await inMigrated('playas')];
  await sql(migrated.deleteSql(), 1);
  replaced.push(await inMigrated('playas'));
  for (const statement of unspaced.createSql()) await sql(statement);
  for (const [i, [code, text]] of UNSPACED.entries()) await sql(unspaced.insertSql(), ...unspaced.insertParams(i + 1, lang(code), [text]));
  // Each query's rows, and what the highlighter marks in them.
  const inUnspaced = async (code, q, options) => {
    const marks = unspaced.highlighter(q, lang(code), options);
    const rows = await sql('SELECT lang, body FROM unspaced_fts WHERE unspaced_fts MATCH ?', unspaced.match(q, lang(code), options));
    return rows.map((r) => [r.lang, ...marks.pieces(r.body).filter((p) => p.hit).map((p) => p.text)]);
  };
  const unspacedFound = [
    await inUnspaced('zh', '米兰 球员'),
    await inUnspaced('zh', '"北京大学"'),
    await inUnspaced('ja', '東京'),
    await inUnspaced('th', 'น้ำ'),
    await inUnspaced('th', 'โรงเรี', { prefix: true }),
    await inUnspaced('zh', '東京'),
  ];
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
    replaced,
    unspaced: unspacedFound,
    split: stems.filter((s) => !terms.has(s)),
    spanish: await match('es', 'noche'),
    hindi: await match('hi', 'किताब'),
    german: await match('de', 'veranos'),
    // FTS5 operators in the input are plain words (and a stray OR or -" is ignored): in "any" mode
    // the row with noche still matches.
    hostile: await match('es', 'OR noche NEAR( *:^ {body} -"', { mode: 'any' }),
    // Synonyms: a word, an entry of several words, and the highlighter's marks.
    synonyms: [
      await match('es', 'veladas', { synonyms }),
      await match('es', 'estío', { synonyms }),
      docs.highlighter('velada', lang('es'), { synonyms }).pieces(ROWS[0][1]).filter((p) => p.hit).map((p) => p.text),
    ],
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
  for (const table of [docs, migrated, unspaced]) for (const statement of table.dropSql()) await sql(statement);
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

// node bench/d1-speed/export.mjs DATA OUT [CHUNK_MB]: writes the MIRACL corpus of one language as
// SQL files for `wrangler d1 execute --remote --file`, indexed by this package (dist/: pnpm build
// first) exactly as an application would: defineSearchTable's table, insertParams' values, and the
// fingerprint. DATA is a language folder as bench/miracl/fetch.sh leaves it (docs*.jsonl.gz);
// OUT gets 000.sql, 001.sql, … of about CHUNK_MB megabytes each (default 90). Rowids follow the
// corpus order, from 1.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { findLanguage } from '../../dist/index.js';
import { languages } from '../../dist/all.js';
import { passages } from './src/table.js';

const [data, out, chunkArg] = process.argv.slice(2);
if (!data || !out) throw new Error('usage: node export.mjs DATA OUT [CHUNK_MB]');
const CHUNK = Number(chunkArg ?? 90) * 1024 * 1024;
const code = path.basename(path.resolve(data));
const language = findLanguage(code, languages);
if (!language) throw new Error(`no language "${code}"`);

// Split on \n only: node:readline also breaks lines at U+2028 and U+2029, which occur in passages.
async function* lines(stream) {
  let buf = '';
  for await (const chunk of stream.setEncoding('utf8')) {
    buf += chunk;
    let i = buf.indexOf('\n');
    while (i >= 0) {
      yield buf.slice(0, i);
      buf = buf.slice(i + 1);
      i = buf.indexOf('\n');
    }
  }
  if (buf) yield buf;
}
// A SQL literal. NUL can't appear in a SQL file; passages don't need it.
const literal = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' || typeof v === 'bigint' ? String(v) : `'${String(v).replaceAll('\u0000', '').replaceAll("'", "''")}'`);
const insert = passages.insertSql().replace(/VALUES \(.*\)$/, 'VALUES ');

fs.mkdirSync(out, { recursive: true });
let file = 0;
let size = 0;
let fd = null;
const open = () => {
  if (fd !== null) fs.closeSync(fd);
  fd = fs.openSync(path.join(out, `${String(file++).padStart(3, '0')}.sql`), 'w');
  size = 0;
};
const write = (sql) => {
  if (fd === null || size > CHUNK) open();
  fs.writeSync(fd, `${sql};\n`);
  size += Buffer.byteLength(sql) + 2;
};

for (const sql of passages.createSql()) write(sql);
const files = fs.readdirSync(data).filter((f) => /^docs.*\.jsonl\.gz$/.test(f)).sort();
let rowid = 0;
const t0 = Date.now();
for (const f of files) {
  for await (const line of lines(fs.createReadStream(path.join(data, f)).pipe(zlib.createGunzip()))) {
    if (!line) continue;
    const { title, text } = JSON.parse(line);
    write(`${insert}(${passages.insertParams(++rowid, language, [title, text]).map(literal).join(', ')})`);
    if (rowid % 100_000 === 0) console.log(`  ${rowid} passages, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
}
const { sql, params } = passages.writeFingerprintSql();
write(sql.replace('VALUES (?, ?)', `VALUES (${params.map(literal).join(', ')})`));
fs.closeSync(fd);
console.log(`${code}: ${rowid} passages in ${file} files, ${((Date.now() - t0) / 1000).toFixed(0)} s`);

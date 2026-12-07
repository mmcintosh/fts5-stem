// sample.mjs JUDGED MOD < corpus.jsonl > sample.jsonl: keeps every passage that has a judgment in
// JUDGED (qrels lines: question, Q0, passage id, relevance), and 1 in MOD of the others, chosen
// by the CRC-32 of the passage id so the sample is the same on every run.
import fs from 'node:fs';
import zlib from 'node:zlib';

const [judgedFile, modArg] = process.argv.slice(2);
const mod = Number(modArg);
if (!judgedFile || !(mod >= 1)) throw new Error('usage: sample.mjs JUDGED MOD');
const judged = new Set(
  fs
    .readFileSync(judgedFile, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => l.split(/\s+/)[2]),
);
let kept = 0;
let seen = 0;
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
for await (const line of lines(process.stdin)) {
  if (!line) continue;
  seen++;
  const { docid } = JSON.parse(line);
  if (judged.has(docid) || zlib.crc32(docid) % mod === 0) {
    process.stdout.write(`${line}\n`);
    kept++;
  }
}
process.stderr.write(`sampled ${kept} of ${seen} passages\n`);

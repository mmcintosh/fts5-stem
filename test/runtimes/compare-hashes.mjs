// Compares the fingerprints printed by another runtime (a JSON file) with Node's.
// Usage: node test/runtimes/compare-hashes.mjs <runtime name> <file>
import { readFileSync } from 'node:fs';
import { hashes } from './hashes.mjs';
const [name, file] = process.argv.slice(2);
const theirs = JSON.parse(readFileSync(file, 'utf8').trim().split('\n').at(-1));
const ours = hashes();
const differ = Object.keys(ours).filter((code) => ours[code] !== theirs[code]);
if (differ.length) {
  console.error(`${name} analyzes these languages differently from Node: ${differ.join(', ')}`);
  process.exit(1);
}
console.log(`${name}: identical output to Node in all ${Object.keys(ours).length} languages`);

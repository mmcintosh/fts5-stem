// Checks the ported stemmers in src/ported/ against the upstream code they were ported from, and
// regenerates what is generated from upstream: the data blocks of galician.js and albanian.js, and
// the stems in test/fixtures/ported-sample.json.
//
//   node tools/vendor-ported.mjs           regenerate and write
//   node tools/vendor-ported.mjs --check   regenerate, then fail if a committed file differs
//   node tools/vendor-ported.mjs --seed words.json
//                                          write the fixture with new words for the languages listed
//                                          ({"bg": {"words": [...], "fuzz": [...]}, ...}), keeping the others'
//
// The reference is upstream itself, run here: Lucene 10.6.1's analyzers (with stop words off), for
// Albanian the AlbanianAnalyzer from Lucene's main branch (in no release yet), compiled against the
// 10.6.1 jars, Wikimedia's SlovakStemmer, compiled against them too, and Orama's Slovenian stemmer. Every download is pinned by its SHA-256. It also
// checks src/ported/java-char.js against Java's own Character tables, and the Galician and Albanian
// ports against every word of Lucene's test vocabularies for them. test/ported.test.ts then
// checks the ports against the fixture, without Java.
//
// Needs Node, Java 21 (javac and java: the ports follow Java 21's Unicode 15 tables) and unzip.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = new URL('..', import.meta.url).pathname;
const FIXTURE = join(root, 'test/fixtures/ported-sample.json');
const check = process.argv.includes('--check');
const seedArg = process.argv.indexOf('--seed');

const LUCENE = '10.6.1';
const JARS = {
  'lucene-core': '13a83b0285b887009bc9f5c02bef91638bf762dc43a74b612cb0cbcc8fe9606c',
  'lucene-analysis-common': '5da88c28ec641d7262c18a76f45b8c0f65aefd524549168a5c0795de9098b185',
};
// Albanian: Lucene main, at the commit the port follows.
const LUCENE_MAIN = '3de32d448b6b7ee6e1c3b5efd2a80f93acc7361a';
const ALBANIAN = {
  'java/org/apache/lucene/analysis/sq/AlbanianAnalyzer.java': '740556bc5c246c41dfe3de0f144e98d754fc5e732333208e94b000cebfd10432',
  'java/org/apache/lucene/analysis/sq/AlbanianLightStemFilter.java': '67aacd9b4cf3cee396e36268dfe5ef63cc3d7e98a083c588a6adbb712e54049c',
  'java/org/apache/lucene/analysis/sq/AlbanianLightStemmer.java': '75f1f3ebc61113da6497919f10f5e980e001a0221aa6b60a4f3c2373d67a7346',
  'java/org/apache/lucene/analysis/sq/AlbanianNormalizationFilter.java': '727bf030170a24edfa3e2c660ae01618e5a1bbfe0480c27ae5cb57d630e0c61e',
  'java/org/apache/lucene/analysis/sq/AlbanianNormalizer.java': 'ceb46573781e2e3885aa8beb806b1d5fe7868184ebea845ca1825c45b22c767b',
  'resources/org/apache/lucene/analysis/sq/cwords.txt': '5d0c0f93c78ddc75c52858185885cb752d6c4fd77fcf8488a04b6a0c8c208206',
  'resources/org/apache/lucene/analysis/sq/stopwords.txt': '94cb66a3628087f0214307f968d40983411c2b67f81e26f791df56f2670ea4b1',
};
// Slovak: Wikimedia's search-extra, opensearch-extra-analysis-slovak (SlovakStemmer.java unchanged since 300248a).
const WIKIMEDIA = '0202434bfd1a3a7e2cf520f7ab2d9fdb67b4f032';
const SLOVAK = {
  'opensearch-extra-analysis-slovak/src/main/java/org/wikimedia/search/extra/analysis/slovak/SlovakStemmer.java':
    'ffd15664b71a5e3b8302e523c29dc5fc32165f88d9d2c6383108dbc12ab45337',
};
// Slovenian: Orama's packages/stemmers/lib/sl.js, at the commit that added it (unchanged since).
const ORAMA = 'f350490a2f87b08391acadfbaf875d9a5e9e2505';
const SLOVENIAN = 'cca48dcf7ee206aaf0d07dcdb6f2d4a319336303387be5530215d8a92b2eddb5';

/** Fixture key (the language's algorithm) for each chain Ref.java runs: Lucene's analyzers, and Wikimedia's Slovak stemmer. */
const LUCENE_LANGS = {
  bg: 'lucene-bulgarian', bn: 'lucene-bengali', gl: 'lucene-galician', lv: 'lucene-latvian', sq: 'lucene-albanian', te: 'lucene-telugu',
  sk: 'wikimedia-slovak',
};
const PORTS = {
  'lucene-albanian': 'albanian', 'lucene-bengali': 'bengali', 'lucene-bulgarian': 'bulgarian', 'lucene-galician': 'galician',
  'lucene-latvian': 'latvian', 'lucene-telugu': 'telugu', 'orama-slovenian': 'slovenian', 'wikimedia-slovak': 'slovak',
};

const work = mkdtempSync(join(tmpdir(), 'ported-'));
process.on('exit', () => rmSync(work, { recursive: true, force: true }));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
// A server that is busy (Maven Central answers 429 to shared CI addresses) or drops the connection is asked
// again, after 5, 15, 45 and 90 seconds. Anything else, such as a 404, fails at once.
const WAITS = [5, 15, 45, 90];
const download = async (url) => {
  for (let i = 0; ; i++) {
    let problem;
    try {
      const res = await fetch(url);
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      problem = `HTTP ${res.status}`;
      if (res.status !== 429 && res.status < 500) throw Object.assign(new Error(`${url}: ${problem}`), { final: true });
    } catch (error) {
      if (error.final) throw error;
      problem ??= error.cause?.message ?? error.message;
    }
    if (i === WAITS.length) throw new Error(`${url}: ${problem}, after ${i + 1} tries`);
    console.log(`    ${url}: ${problem}; trying again in ${WAITS[i]} s`);
    await new Promise((resolve) => setTimeout(resolve, WAITS[i] * 1000));
  }
};
const fetchPinned = async (url, hash, file) => {
  const bytes = await download(url);
  if (sha256(bytes) !== hash) throw new Error(`${url}: SHA-256 ${sha256(bytes)}, expected ${hash}`);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, bytes);
  return bytes;
};

console.log(`==> Fetching Lucene ${LUCENE}, Albanian from Lucene main ${LUCENE_MAIN.slice(0, 7)}, Wikimedia ${WIKIMEDIA.slice(0, 7)}, Orama ${ORAMA.slice(0, 7)}`);
const jars = [];
for (const [name, hash] of Object.entries(JARS)) {
  const file = join(work, `${name}-${LUCENE}.jar`);
  await fetchPinned(`https://repo1.maven.org/maven2/org/apache/lucene/${name}/${LUCENE}/${name}-${LUCENE}.jar`, hash, file);
  jars.push(file);
}
const sources = join(work, 'sq');
for (const [path, hash] of Object.entries(ALBANIAN)) {
  await fetchPinned(`https://raw.githubusercontent.com/apache/lucene/${LUCENE_MAIN}/lucene/analysis/common/src/${path}`, hash, join(sources, path));
}
for (const [path, hash] of Object.entries(SLOVAK)) {
  await fetchPinned(`https://raw.githubusercontent.com/wikimedia/search-extra/${WIKIMEDIA}/${path}`, hash, join(work, 'sk', path));
}
const slovenianFile = join(work, 'sl.mjs');
await fetchPinned(`https://raw.githubusercontent.com/oramasearch/orama/${ORAMA}/packages/stemmers/lib/sl.js`, SLOVENIAN, slovenianFile);

console.log('==> Compiling the reference');
const classes = join(work, 'classes');
const classpath = [classes, ...jars].join(':');
execFileSync('javac', ['-d', classes, '-cp', jars.join(':'), join(root, 'tools/ported/Ref.java'),
  ...Object.keys(ALBANIAN).filter((p) => p.endsWith('.java')).map((p) => join(sources, p)),
  ...Object.keys(SLOVAK).map((p) => join(work, 'sk', p))], { stdio: 'inherit' });
for (const p of Object.keys(ALBANIAN).filter((p) => p.startsWith('resources/'))) {
  const dest = join(classes, p.slice('resources/'.length));
  mkdirSync(join(dest, '..'), { recursive: true });
  writeFileSync(dest, readFileSync(join(sources, p)));
}
const ref = (arg, input = '') => execFileSync('java', ['-cp', classpath, 'Ref', arg], { input, encoding: 'utf8', maxBuffer: 1 << 28 });

const outputs = new Map(); // file -> new contents
const splice = (file, body) => {
  const path = join(root, file);
  const src = outputs.get(path) ?? readFileSync(path, 'utf8');
  const a = src.indexOf('// BEGIN GENERATED');
  const b = src.indexOf('// END GENERATED');
  if (a < 0 || b < a) throw new Error(`${file}: no GENERATED markers`);
  outputs.set(path, src.slice(0, src.indexOf('\n', a) + 1) + body + src.slice(b));
};

console.log('==> Java 21 character tables');
const chars = ref('chars').split('\n');
if (chars[0] !== 'java 21') throw new Error(`the reference needs Java 21, this is ${chars[0]}`);
const javaChar = await import(pathToFileURL(join(root, 'src/ported/java-char.js')).href);
const lower = new Map();
const digit = new Map();
for (const line of chars.slice(1)) {
  const [kind, cp, value] = line.split(' ');
  if (kind === 'L') lower.set(parseInt(cp, 16), parseInt(value, 16));
  if (kind === 'D') digit.set(parseInt(cp, 16), Number(value));
}
for (let cp = 0; cp <= 0x10ffff; cp++) {
  if (javaChar.toLowerCase(cp) !== (lower.get(cp) ?? cp)) throw new Error(`java-char.js: toLowerCase(U+${cp.toString(16)}) differs from Java 21`);
  if (javaChar.digitValue(cp) !== (digit.get(cp) ?? -1)) throw new Error(`java-char.js: digitValue(U+${cp.toString(16)}) differs from Java 21`);
}
console.log(`    java-char.js matches: ${lower.size} lowercase mappings, ${digit.size} digits`);

console.log('==> Data from galician.rslp and cwords.txt');
{
  const text = execFileSync('unzip', ['-p', jars[1], 'org/apache/lucene/analysis/gl/galician.rslp'], { encoding: 'utf8' });
  // RSLPStemmerBase.parse, line for line. Java's \s is [ \t\n\x0B\f\r].
  const S = '[ \\t\\n\\x0B\\f\\r]';
  const headerPattern = new RegExp(`^\\{${S}*"([^"]*)",${S}*([0-9]+),${S}*(0|1),${S}*\\{(.*)\\},${S}*$`);
  const stripPattern = new RegExp(`^\\{${S}*"([^"]*)",${S}*([0-9]+)${S}*\\}${S}*(,|(\\}${S}*;))$`);
  const repPattern = new RegExp(`^\\{${S}*"([^"]*)",${S}*([0-9]+),${S}*"([^"]*)"\\}${S}*(,|(\\}${S}*;))$`);
  const excPattern = new RegExp(`^\\{${S}*"([^"]*)",${S}*([0-9]+),${S}*"([^"]*)",${S}*\\{(.*)\\}${S}*\\}${S}*(,|(\\}${S}*;))$`);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: String.trim removes every code unit up to U+0020.
  const javaTrim = (s) => s.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '');
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.at(-1) === '') lines.pop();
  let pos = 0;
  const readLine = () => {
    while (pos < lines.length) {
      const line = javaTrim(lines[pos++]);
      if (line.length > 0 && line[0] !== '#') return line;
    }
    return null;
  };
  const parseList = (s) => (s.length === 0 ? null : s.split(',').map((x) => javaTrim(x)).map((x) => x.substring(1, x.length - 1)));
  const steps = new Map();
  for (let header = readLine(); header !== null; header = readLine()) {
    const m = headerPattern.exec(header);
    if (!m) throw new Error(`galician.rslp: illegal step header at line ${pos}`);
    const type = Number(m[3]);
    const suffixes = parseList(m[4]);
    let min = parseInt(m[2], 10);
    const rules = [];
    let closed = false;
    for (let line = readLine(); line !== null; line = readLine()) {
      const strip = stripPattern.exec(line);
      const rep = strip ? null : repPattern.exec(line);
      const exception = strip || rep ? null : excPattern.exec(line);
      if (strip) rules.push([strip[1], parseInt(strip[2], 10), '']);
      else if (rep) rules.push([rep[1], parseInt(rep[2], 10), rep[3]]);
      else if (exception) {
        const exc = parseList(exception[4]);
        for (const e of exc) if (!e.endsWith(exception[1])) throw new Error(`galician.rslp: useless exception '${e}'`);
        rules.push([exception[1], parseInt(exception[2], 10), exception[3], type === 1 ? [...new Set(exc)] : exc]);
      } else throw new Error(`galician.rslp: illegal rule at line ${pos}`);
      if (line.endsWith(';')) {
        closed = true;
        break;
      }
    }
    if (!closed) throw new Error(`galician.rslp: step ${m[1]} not closed`);
    if (min === 0) min = Math.min(...rules.map(([suffix, ruleMin]) => ruleMin + suffix.length));
    steps.set(m[1], { type, min, suffixes: suffixes?.length ? suffixes : null, rules });
  }
  const order = ['Plural', 'Unification', 'Adverb', 'Augmentative', 'Noun', 'Verb', 'Vowel'];
  const step = (n) => {
    const s = steps.get(n);
    if (!s) throw new Error(`galician.rslp: no step ${n}`);
    return `[${s.min}, ${s.type}, ${JSON.stringify(s.suffixes)}, ${JSON.stringify(s.rules)}]`;
  };
  splice('src/ported/galician.js',
    '// galician.rslp, parsed: each step is [min word length, exception type (0 suffixes, 1 whole words), required endings or\n' +
    '// null, rules [suffix, min stem length, replacement, exceptions?]].\n' +
    order.map((n) => `const ${n.toUpperCase()} = ${step(n)};\n`).join(''));
}
{
  // AlbanianNormalizer's static block: BufferedReader.readLine, then String.strip.
  const text = readFileSync(join(sources, 'resources/org/apache/lucene/analysis/sq/cwords.txt'), 'utf8');
  const ws = '[\\t\\n\\x0B\\f\\r\\x1C-\\x20\\u1680\\u2000-\\u2006\\u2008-\\u200A\\u2028\\u2029\\u205F\\u3000]';
  const strip = (s) => s.replace(new RegExp(`^${ws}+|${ws}+$`, 'g'), '');
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.at(-1) === '') lines.pop();
  const words = new Set();
  const prefixes = new Set();
  for (let line of lines) {
    line = strip(line);
    if (line.length === 0 || line.startsWith('#')) continue;
    if (/\s/.test(line)) throw new Error(`cwords.txt: an entry with a space: ${line}`);
    if (line.endsWith('*')) prefixes.add(line.slice(0, -1));
    else words.add(line);
  }
  splice('src/ported/albanian.js',
    '// cwords.txt: whole words, and prefixes (the entries ending in *).\n' +
    `const KEEP_C_WORDS = ${JSON.stringify([...words].join(' '))};\n` +
    `const KEEP_C_PREFIXES = ${JSON.stringify([...prefixes].join(' '))};\n`);
}

const { stemmer: slovenian } = await import(pathToFileURL(slovenianFile).href);
const ports = {};
for (const [key, file] of Object.entries(PORTS)) ports[key] = (await import(pathToFileURL(join(root, `src/ported/${file}.js`)).href)).stem;
/** Upstream's stem of each word, keeping only words upstream's tokenizer leaves as one token, and checking the port gives the same. */
const reference = (key, words) => {
  for (const w of words) if (!w || /\s/.test(w) || !w.isWellFormed()) throw new Error(`${key}: not one word: ${JSON.stringify(w)}`);
  let pairs;
  if (key === 'orama-slovenian') {
    pairs = words.map((w) => [w, slovenian(w)]);
  } else {
    const code = Object.keys(LUCENE_LANGS).find((c) => LUCENE_LANGS[c] === key);
    const lines = ref(code, `${words.join('\n')}\n`).split('\n').slice(0, words.length);
    // A word Lucene's tokenizer splits or drops is not a test of the stemmer.
    pairs = lines.map((line, i) => [words[i], line.split('\t')[1] ?? '']).filter(([, stem]) => stem && !stem.includes(' '));
  }
  // Java writes a lone surrogate as '?': keep only words whose stem is well-formed in the port too.
  pairs = pairs.filter(([w]) => ports[key](w).isWellFormed());
  const wrong = pairs.filter(([w, stem]) => ports[key](w) !== stem);
  if (wrong.length) throw new Error(`src/ported/${PORTS[key]}.js differs from upstream on ${wrong.length} words: ${JSON.stringify(wrong.slice(0, 5))}`);
  return pairs;
};

console.log("==> Lucene's test vocabularies");
for (const [key, zip, entry, hash] of [
  ['lucene-galician', 'gl/gltestdata.zip', 'gl.txt', 'fe014ce514e1588e885228f702aac0c151245fcbce13bdb084aae1458c5be0f0'],
  ['lucene-albanian', 'sq/sqlighttestdata.zip', 'sqlight.txt', '5a7a0f63c7fd683001804c98b6352a50d903ba52499e212941fdbe5f6be09a89'],
]) {
  const file = join(work, zip);
  await fetchPinned(`https://raw.githubusercontent.com/apache/lucene/${LUCENE_MAIN}/lucene/analysis/common/src/test/org/apache/lucene/analysis/${zip}`, hash, file);
  const vocabulary = execFileSync('unzip', ['-p', file, entry], { encoding: 'utf8', maxBuffer: 1 << 26 })
    .split('\n').filter(Boolean).map((line) => line.split('\t'));
  // The port against Lucene's analyzer on every word, then against the test's own expected stems. Galician's test
  // runs the whole chain; Albanian's runs the stemmer without the normalizer, so only some of its words test the chain.
  const pairs = reference(key, vocabulary.map(([word]) => word));
  const expected = new Map(vocabulary);
  const agree = pairs.filter(([word, stem]) => expected.get(word) === stem).length;
  if (key === 'lucene-galician' && (agree !== vocabulary.length || pairs.length !== vocabulary.length)) {
    throw new Error(`${zip}: ${agree} of ${vocabulary.length} words give the test's stem`);
  }
  console.log(`    ${zip}: the port matches Lucene on all ${pairs.length} words; ${agree} give the test's expected stem`);
}

console.log('==> Reference stems for the fixture');
const seed = seedArg >= 0 ? JSON.parse(readFileSync(process.argv[seedArg + 1], 'utf8')) : null;
const keyOf = (lang) => LUCENE_LANGS[lang] ?? (lang === 'sl' ? 'orama-slovenian' : lang);
const current = {
  ...Object.fromEntries(Object.entries(JSON.parse(readFileSync(FIXTURE, 'utf8')))
    .map(([key, lists]) => [key, { words: lists.words.map(([w]) => w), fuzz: lists.fuzz.map(([w]) => w) }])),
  ...(seed ? Object.fromEntries(Object.entries(seed).map(([lang, lists]) => [keyOf(lang), lists])) : {}),
};
const sample = {};
for (const key of Object.keys(current).sort()) {
  if (!PORTS[key]) throw new Error(`unknown language ${key}`);
  sample[key] = { words: reference(key, current[key].words), fuzz: reference(key, current[key].fuzz) };
  console.log(`    ${key}: ${sample[key].words.length} words and ${sample[key].fuzz.length} random words`);
}
if (Object.keys(sample).sort().join() !== Object.keys(PORTS).sort().join()) throw new Error('the fixture must cover every port');
outputs.set(FIXTURE, `${JSON.stringify(sample)}\n`);

const stale = [...outputs].filter(([file, text]) => {
  try {
    return readFileSync(file, 'utf8') !== text;
  } catch {
    return true;
  }
});
if (check) {
  if (stale.length) {
    for (const [file] of stale) console.error(`    differs: ${file.slice(root.length)}`);
    process.exit(1);
  }
  console.log('==> Everything matches upstream');
} else {
  for (const [file, text] of stale) writeFileSync(file, text);
  console.log(`==> Wrote ${stale.length} file${stale.length === 1 ? '' : 's'}`);
}

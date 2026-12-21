// quality.mjs: how well each stemmer groups the forms of a word, against two kinds of gold data
// (fetch them with ./fetch.sh; run pnpm build first, as this uses the built package):
//   UniMorph: every inflected form of each dictionary word, each counted once.
//   Universal Dependencies (UD): running text, each form weighted by how often it occurs.
// Forms of one word are forms that share a lemma. The score is B-cubed: for each form, precision is
// the share of the forms with its stem that are forms of its word, and recall the share of its word's
// forms that have its stem. F1 combines the two. Each is averaged over forms (UniMorph) or tokens (UD),
// and given for nouns and adjectives, verbs, and all forms. Baselines: no stemming, and the first five
// letters. For comparison, four languages the package stems with Snowball. Forms the package would
// split into several words (hyphenated ones, abbreviations ending in a dot) are left out.
// Two languages use a related language's stemmer, and are scored here to show it works: Croatian
// (Serbian's; UniMorph's Serbo-Croatian, Latin script only) and Malay (Indonesian's; MALINDO Morph,
// forms grouped by root, each form once). Slovak is also scored with the Czech and Slovenian stemmers.
//   node bench/stemmers/quality.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';
import { createAnalyzer, findLanguage } from '../../dist/index.js';
import { WORD_PATTERN } from '../../dist/internals.js';
import { languages } from '../../dist/all.js';

const WORK = new URL('work/', import.meta.url).pathname;
if (!fs.existsSync(WORK)) throw new Error('no data: run bench/stemmers/fetch.sh first');

const stemmer = (code) => {
  const analyzer = createAnalyzer(findLanguage(code, languages), { tag: false });
  return (w) => analyzer.stemWord(w) || w;
};
// Only forms that are one word to the package: in text, по-голям or най-голям would be two.
const oneWord = new RegExp(`^(?:${WORD_PATTERN.source})$`, 'u');
const firstFive = (w) => [...w].slice(0, 5).join('');
const lower = (s) => s.normalize('NFC').toLowerCase();

/** B-cubed over forms, each with a weight and its lemmas. */
function score(forms, stem) {
  const byStem = new Map();
  const byLemma = new Map();
  const stems = new Map();
  for (const [form, { lemmas }] of forms) {
    const s = stem(form);
    stems.set(form, s);
    if (!byStem.has(s)) byStem.set(s, []);
    byStem.get(s).push(form);
    for (const l of lemmas) {
      if (!byLemma.has(l)) byLemma.set(l, new Set());
      byLemma.get(l).add(form);
    }
  }
  let p = 0;
  let r = 0;
  let total = 0;
  for (const [form, { lemmas, weight }] of forms) {
    const mates = new Set();
    for (const l of lemmas) for (const x of byLemma.get(l)) mates.add(x);
    let same = 0;
    let both = 0;
    let mateWeight = 0;
    for (const x of byStem.get(stems.get(form))) {
      same += forms.get(x).weight;
      if (mates.has(x)) both += forms.get(x).weight;
    }
    for (const x of mates) mateWeight += forms.get(x).weight;
    p += (weight * both) / same;
    r += (weight * both) / mateWeight;
    total += weight;
  }
  p /= total;
  r /= total;
  return { p, r, f: (2 * p * r) / (p + r), total };
}

const add = (forms, form, lemma, weight) => {
  if (!forms.has(form)) forms.set(form, { lemmas: new Set(), weight: 0 });
  const entry = forms.get(form);
  entry.lemmas.add(lemma);
  entry.weight += weight;
};

const hash = (s) => [...s].reduce((h, c) => Math.imul(h ^ c.codePointAt(0), 16777619), 2166136261) >>> 0;
/**
 * A UniMorph file's lines, 1 word in `sample` (by a hash of the lemma). Slovak's is compressed and 1.5 GB
 * when not, too long for one string, so it is read through xz once, line by line.
 */
const lineCache = new Map();
async function readLines(file, sample) {
  if (!file.endsWith('.xz')) return fs.readFileSync(`${WORK}unimorph/${file}`, 'utf8').split('\n');
  const xz = spawn('xz', ['-dc', `${WORK}unimorph/${file}`], { stdio: ['ignore', 'pipe', 'inherit'] });
  const lines = [];
  for await (const line of readline.createInterface({ input: xz.stdout, crlfDelay: Number.POSITIVE_INFINITY })) {
    if (!(hash(line.split('\t')[0]) % sample)) lines.push(line);
  }
  return lines;
}

/** UniMorph: each form and lemma once; for Spanish and Slovak, 1 word in 20 or 50 (by a hash of the lemma), to keep it quick; optionally only forms in one script. */
function unimorph(file, part, sample = 1, script) {
  const forms = new Map();
  for (const line of lineCache.get(file)) {
    const [lemma, form, features = ''] = line.split('\t');
    if (!oneWord.test(lemma) || !oneWord.test(form) || !part.unimorph.test(features.split(';')[0])) continue;
    if (script && !(script.test(lemma) && script.test(form))) continue;
    if (sample > 1 && hash(lemma) % sample) continue;
    for (const f of [form, lemma]) forms.set(lower(f), { lemmas: new Set([...(forms.get(lower(f))?.lemmas ?? []), lower(lemma)]), weight: 1 });
  }
  return forms;
}

/** UD: nouns, adjectives, verbs and proper nouns in the treebanks' running text, weighted by count. */
function ud(banks, part) {
  const forms = new Map();
  for (const bank of banks) {
    const dir = `${WORK}ud/${bank}/`;
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.conllu'))) {
      for (const line of fs.readFileSync(dir + file, 'utf8').split('\n')) {
        const c = line.split('\t');
        if (c.length < 4 || !/^\d+$/.test(c[0]) || !part.ud.test(c[3])) continue;
        if (!oneWord.test(c[1]) || c[2] === '_') continue;
        add(forms, lower(c[1]), lower(c[2]), 1);
      }
    }
  }
  return forms;
}

const PARTS = [
  { name: 'nouns+adj', unimorph: /^(N|ADJ)$/, ud: /^(NOUN|ADJ)$/ },
  { name: 'verbs', unimorph: /^V/, ud: /^VERB$/ },
  { name: 'all', unimorph: /./, ud: /^(NOUN|ADJ|VERB|PROPN)$/ },
];
const RUNS = [
  // [code, UniMorph file (and sample), UD treebanks]
  ['sq', ['sqi/sqi'], ['Albanian-STAF', 'Albanian-TSA']],
  ['bn', ['ben/ben'], []],
  ['bg', ['bul/bul'], ['Bulgarian-BTB']],
  ['hr', ['hbs/hbs', 1, /^\p{Script=Latin}+$/u], ['Croatian-SET']],
  ['sr', null, ['Serbian-SET']],
  ['gl', null, ['Galician-CTG', 'Galician-TreeGal']],
  ['lv', ['lav/lav'], ['Latvian-LVTB']],
  ['sk', ['slk/slk.xz', 50], ['Slovak-SNK']],
  ['sl', ['slv/slv'], ['Slovenian-SSJ']],
  ['te', ['tel/tel'], []],
  ['es', ['spa/spa', 20], ['Spanish-AnCora']],
  ['hi', ['hin/hin'], ['Hindi-HDTB']],
  ['uk', ['ukr/ukr'], ['Ukrainian-IU']],
];

/** MALINDO Morph: checked rows (cc, ec), or only those from Malay sources; each form once, grouped by root. */
function malindo(malayOnly) {
  const forms = new Map();
  for (const line of fs.readFileSync(`${WORK}malindo/malindo_dic_2024.tsv`, 'utf8').split('\n')) {
    const c = line.split('\t');
    if (c.length < 10 || (malayOnly ? !/^Melayu/.test(c[7]) : !/^(cc|ec)-/.test(c[0]))) continue;
    const form = lower(c[2]);
    if (oneWord.test(form)) add(forms, form, lower(c[1]), 1);
  }
  return forms;
}

for (const [, um] of RUNS) if (um && !lineCache.has(um[0])) lineCache.set(um[0], await readLines(um[0], um[1] ?? 1));

const pct = (x) => (100 * x).toFixed(1);
const cell = (s) => `${pct(s.p)}/${pct(s.r)}/${pct(s.f)}`.padEnd(18);
for (const [title, unit] of [['UniMorph', 'forms'], ['UD', 'tokens']]) {
  console.log(`\n${title}: B-cubed precision/recall/F1 (${unit})`);
  console.log(`${'language'.padEnd(12)}${'part'.padEnd(11)}${unit.padStart(7)}  ${'none'.padEnd(18)}${'first 5'.padEnd(18)}stemmer`);
  for (const [code, um, banks] of RUNS) {
    if (title === 'UniMorph' ? !um : !banks.length) continue;
    const name = code === 'hr' ? 'Croatian' : findLanguage(code, languages).name;
    for (const part of PARTS) {
      const forms = title === 'UniMorph' ? unimorph(um[0], part, um[1], um[2]) : ud(banks, part);
      if (forms.size < 200) continue;
      const scores = [(w) => w, firstFive, stemmer(code)].map((s) => score(forms, s));
      console.log(`${name.padEnd(12)}${part.name.padEnd(11)}${String(scores[0].total).padStart(7)}  ${scores.map(cell).join('')}`);
    }
  }
}

console.log('\nMALINDO Morph, Malay with the Indonesian stemmer: B-cubed precision/recall/F1 (forms, grouped by root)');
console.log(`${'set'.padEnd(23)}${'forms'.padStart(7)}  ${'none'.padEnd(18)}${'first 5'.padEnd(18)}stemmer`);
for (const [name, malayOnly] of [['checked, all sources', false], ['Malay sources only', true]]) {
  const forms = malindo(malayOnly);
  const scores = [(w) => w, firstFive, stemmer('ms')].map((s) => score(forms, s));
  console.log(`${name.padEnd(23)}${String(scores[0].total).padStart(7)}  ${scores.map(cell).join('')}`);
}

console.log('\nSlovak with related languages\' stemmers, all forms: B-cubed precision/recall/F1');
console.log(`${'stemmer'.padEnd(12)}${'data'.padEnd(11)}${'forms'.padStart(7)}  ${'none'.padEnd(18)}${'first 5'.padEnd(18)}stemmer`);
for (const code of ['sk', 'cs', 'sl']) {
  const all = PARTS.find((p) => p.name === 'all');
  for (const [data, forms] of [['UniMorph', unimorph('slk/slk.xz', all, 50)], ['UD', ud(['Slovak-SNK'], all)]]) {
    const scores = [(w) => w, firstFive, stemmer(code)].map((s) => score(forms, s));
    console.log(`${findLanguage(code, languages).name.padEnd(12)}${data.padEnd(11)}${String(scores[0].total).padStart(7)}  ${scores.map(cell).join('')}`);
  }
}


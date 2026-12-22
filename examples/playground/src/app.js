// The playground: SQLite's official WebAssembly build and fts5-stem, in the page. Everything the
// page shows goes in as text, never as HTML.
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { createAnalyzer, defineSearchTable, defineWordList, parseQuery } from 'fts5-stem';
import { languages as every } from 'fts5-stem/all';
import { POSTCARDS } from './postcards.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};
const byCode = (code) => every.find((l) => l.code === code);
const RTL = new Set(['ar', 'fa', 'yi']);
/** What a card's language is called, and its tag: Croatian and Bosnian cards use the Serbian stemmer, and Malay ones the Indonesian. */
const nameOf = (card) => card.name ?? byCode(card.lang).name;
/** Every name a stemmer goes by on the cards: "Serbian, Croatian, Bosnian". */
const namesOf = (code) => [...new Set([byCode(code).name, ...[...rows.values()].filter((c) => c.lang === code).map(nameOf)])].join(', ');

/** Text in a language: read aloud, hyphenated and laid out as that language. */
const said = (tag, language, props = {}, ...children) => el(tag, { lang: language.code, dir: RTL.has(language.code) ? 'rtl' : 'ltr', ...props }, ...children);

/** Searches to try: what to type, the language to choose, and what they show. */
export const EXAMPLES = [
  { q: 'casa', note: 'One word, four languages: Spanish, Portuguese and Galician casas, Italian case.' },
  { q: 'mangiare', note: 'The verb finds mangiato, “eaten”.' },
  { q: 'cancoin', note: 'A typo. The cards’ own words are the dictionary it’s corrected from.' },
  { q: 'книга', note: '“Book” in Russian and Ukrainian is книгу when you buy one.' },
  { q: 'talo', note: 'Finnish “house”: talossa is in the house, talon is of the house.' },
  { q: '大学', note: 'Chinese has no spaces, so 大学 is found inside 北京大学.' },
  { q: 'كتاب', note: 'Arabic “book” finds كتابا, “a book” as an object, and the same word in Persian.' },
  { q: 'noche', note: 'In any language, this also finds German noch, “still”: read as German, noche has that stem. Now choose Spanish.' },
  { q: 'casa OR haus OR maison', note: 'Either of several words.' },
  { q: '"noches de verano"', note: 'In quotes, only the words as written.' },
];

/** The table, with the package's columns: the text, its stems next to it, and each row's language. */
const cards = defineSearchTable({ name: 'cards', columns: ['place', 'body'] });
const words = defineWordList(cards);
/** The same text as SQLite alone would search it: its default tokenizer, and its English stemmer. */
const ALONE = [
  { name: 'plain', label: 'FTS5 alone', tokenizer: 'unicode61' },
  { name: 'porter', label: 'with its English stemmer', tokenizer: 'porter unicode61' },
];

const rows = new Map();
const languages = [...new Set(POSTCARDS.map((p) => p.lang))].map(byCode);
let db;
let runner;

const all = (sql, bind) => db.exec({ sql, bind: bind?.length ? bind : undefined, rowMode: 'object', returnValue: 'resultRows' });

function add(card) {
  const id = rows.size + 1;
  const language = byCode(card.lang);
  rows.set(id, card);
  all(cards.insertSql(), cards.insertParams(id, language, [card.place, card.text]));
  for (const { name } of ALONE) all(`INSERT INTO ${name} (rowid, place, body) VALUES (?, ?, ?)`, [id, card.place, card.text]);
}

/** How many rows a search for the words alone finds in one of SQLite's own tables. */
function countAlone(name, query) {
  const quoted = (query.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).map((w) => `"${w}"`).join(' ');
  return quoted ? all(`SELECT count(*) AS n FROM ${name} WHERE ${name} MATCH ?`, [quoted])[0].n : 0;
}

const analyzers = new Map();
const analyzerFor = (language) => {
  if (!analyzers.has(language.code)) analyzers.set(language.code, createAnalyzer(language));
  return analyzers.get(language.code);
};
const stemsOf = (language, text) => analyzerFor(language).analyzeText(text).split(' ').filter(Boolean);

/** One card of each language, then the second of each, and so on. */
function mixed(entries) {
  const seen = new Map();
  const turn = entries.map(([id, c]) => {
    const n = (seen.get(nameOf(c)) ?? 0) + 1;
    seen.set(nameOf(c), n);
    return { id, n };
  });
  return turn.toSorted((a, b) => a.n - b.n).map((t) => t.id);
}

/** A stem with its language tag in colour. */
const stemCode = (language, stem) =>
  el('code', { dir: 'ltr' }, ...(stem.startsWith(language.code) ? [el('span', { className: 'tag' }, language.code), el('bdi', {}, stem.slice(language.code.length))] : [stem]));

/** Why a card matched: each word marked in it, and the stem it shares with a word of the search. */
function whyMatched(language, hits, query) {
  const typed = query.match(/[\p{L}\p{M}\p{N}'’]+/gu) ?? [];
  const list = el('ul', { className: 'why' });
  const seen = new Set();
  for (const hit of hits) {
    const key = hit.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const stems = stemsOf(language, hit);
    const pair = typed.flatMap((w) => stemsOf(language, w).filter((s) => stems.includes(s)).map((stem) => ({ w, stem })))[0];
    const same = typed.some((w) => w.toLowerCase() === key);
    list.append(
      el('li', {}, said('bdi', language, {}, hit), ...(same ? [' is the word itself'] : pair ? [' and ', said('bdi', language, {}, pair.w), ' share the stem ', stemCode(language, pair.stem)] : [' has the words as written'])),
    );
  }
  return list;
}

function cardItem(id, marks, query) {
  const card = rows.get(id);
  const language = byCode(card.lang);
  const hits = [];
  const inline = (text) =>
    marks
      ? marks.pieces(text, language).map((p) => {
          if (!p.hit) return p.text;
          hits.push(p.text);
          return el('mark', {}, p.text);
        })
      : [text];
  const item = el('li', { className: 'card' });
  item.append(
    el('img', { src: `photos/${card.photo}.webp`, alt: card.alt, width: 600, height: 400, loading: 'lazy', decoding: 'async' }),
    said('h3', language, {}, ...inline(card.place)),
    el('span', { className: 'stamp' }, nameOf(card)),
    said('p', language, { className: 'message', ...(card.as && { lang: card.as }) }, ...inline(card.text)),
  );
  if (card.en) item.append(el('p', { className: 'english soft' }, card.en));
  if (hits.length) item.append(whyMatched(language, hits, query));
  if (hits.length) item.classList.add('wide-why');
  return item;
}

const plural = (n) => (n === 1 ? '1 card' : `${n} cards`);
let latest = 0;

async function search({ fix = true, typing = false } = {}) {
  const ticket = ++latest;
  const typed = $('q').value;
  const chosen = $('lang').value;
  const within = chosen === 'all' ? languages : [byCode(chosen)];
  const params = new URLSearchParams({ ...(typed.trim() && { q: typed }), ...(chosen !== 'all' && { lang: chosen }) });
  history.replaceState(null, '', params.size ? `?${params}` : location.pathname);
  const note = EXAMPLES.find((e) => e.q === typed.trim())?.note;

  if (!typed.trim()) {
    const shown = [...rows].filter(([, c]) => chosen === 'all' || c.lang === chosen);
    $('summary').replaceChildren(el('p', {}, `${plural(shown.length)} in the box.`));
    $('cards').replaceChildren(...mixed(shown).map((id) => cardItem(id)));
    return;
  }

  // While typing, the last word may be unfinished: it counts as the start of a word, and isn't corrected.
  const options = { prefix: typing };
  const { query, corrections } = fix ? await words.correct(runner, typed, within, options) : { query: typed, corrections: [] };
  if (ticket !== latest) return;
  const match = cards.match(query, within, options);
  const found = match ? all(`SELECT rowid AS id FROM cards WHERE ${cards.matchSql()} ${chosen === 'all' ? '' : 'AND lang = ? '}ORDER BY ${cards.orderBySql()}`, [match, ...(chosen === 'all' ? [] : [chosen])]) : [];
  const marks = match ? cards.highlighter(query, within, options) : undefined;

  const summary = [];
  const first = el('p', {}, el('strong', {}, `${plural(found.length)} found`));
  if (corrections.length) {
    const asTyped = el('button', { type: 'button', onclick: () => search({ fix: false }) }, `Search for ${typed} instead`);
    first.append(' for ', el('strong', {}, query), '. ', asTyped);
  }
  summary.push(first);
  // Only for plain words: quotes, OR and exclusions mean other things to SQLite.
  const parsed = parseQuery(typed);
  const isPlain = !/["-]|\bOR\b/.test(typed) && parsed;
  if (note) summary.push(el('p', {}, note));
  if (isPlain && !typing) {
    const [plain, porter] = ALONE.map((t) => countAlone(t.name, typed));
    summary.push(el('p', { className: 'soft' }, `The same words in SQLite: ${ALONE[0].label} finds ${plain}, ${ALONE[1].label} ${porter}.`));
  }
  if (!found.length) summary.push(el('p', {}, chosen === 'all' ? 'No card has that word. Try one of the searches above.' : `No card in ${namesOf(chosen)} has that word. Choose “Any language” to search them all.`));
  $('summary').replaceChildren(...summary);
  $('cards').replaceChildren(...found.map(({ id }) => cardItem(id, marks, query)));
}

function showStems() {
  const language = byCode($('stems-lang').value);
  const spans = analyzerFor(language).tokenSpans($('stems-text').value);
  const text = $('stems-text').value;
  $('stems').replaceChildren(
    ...spans.slice(0, 60).map((s) => el('li', {}, said('bdi', language, {}, text.slice(s.start, s.end)), stemCode(language, stemsOf(language, text.slice(s.start, s.end)).join(' ')))),
  );
}

const SAMPLES = Object.fromEntries(POSTCARDS.map((p) => [p.lang, p.text.split(/(?<=[.。])/)[0]]));

async function start() {
  const sqlite3 = await sqlite3InitModule();
  db = new sqlite3.oo1.DB(':memory:');
  // SQLite's WebAssembly build has its own API: a runner written by hand, as for any other client.
  runner = {
    all: (sql, params) => all(sql, params),
    run: (sql, params) => all(sql, params),
    batch: (list) => db.transaction(() => { for (const s of list) all(s.sql, s.params); }),
  };
  for (const sql of [...cards.migrationSql(), ...words.createSql()]) db.exec(sql);
  for (const t of ALONE) db.exec(`CREATE VIRTUAL TABLE ${t.name} USING fts5(place, body, tokenize = '${t.tokenizer}')`);
  db.transaction(() => { for (const card of POSTCARDS) add(card); });
  await words.refresh(runner);

  const byName = (a, b) => a.name.localeCompare(b.name, 'en');
  $('lang').append(...languages.toSorted(byName).map((l) => el('option', { value: l.code }, namesOf(l.code))));
  $('stems-lang').append(...every.map((l) => el('option', { value: l.code }, l.name)));
  $('stems-lang').value = 'es';
  $('stems-text').value = SAMPLES.es;
  $('examples').append(...EXAMPLES.map((e) => el('li', {}, el('button', { type: 'button', onclick: () => { $('q').value = e.q; $('lang').value = 'all'; clearTimeout(timer); search(); } }, el('bdi', {}, e.q)))));

  let timer;
  $('q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => search({ typing: true }), 120); });
  $('form').addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(timer); search(); });
  $('lang').addEventListener('change', () => { clearTimeout(timer); search(); });
  $('stems-text').addEventListener('input', showStems);
  $('stems-lang').addEventListener('change', () => { $('stems-text').value = SAMPLES[$('stems-lang').value] ?? ''; showStems(); });

  const params = new URLSearchParams(location.search);
  $('q').value = params.get('q') ?? '';
  if (languages.some((l) => l.code === params.get('lang'))) $('lang').value = params.get('lang');
  $('q').disabled = $('lang').disabled = false;
  showStems();
  await search();
  document.documentElement.dataset.ready = 'true';
}

start().catch((error) => {
  console.error(error);
  $('summary').replaceChildren(el('p', {}, 'The search could not start. This page needs a browser with WebAssembly.'));
});

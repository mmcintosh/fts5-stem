// The playground: SQLite's official WebAssembly build and fts5-stem, in the page. Everything the
// page shows goes in as text, never as HTML.
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { createAnalyzer, defineSearchTable, defineWordList, parseQuery } from 'fts5-stem';
import { languages as every } from 'fts5-stem/all';
import { POSTCARDS } from './postcards.js';
import { UI } from './ui.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};
const byCode = (code) => every.find((l) => l.code === code);
const RTL = new Set(['ar', 'fa', 'yi']);
/** Text in a language: read aloud, hyphenated and laid out as that language. */
const said = (tag, language, props = {}, ...children) => el(tag, { lang: language.code, dir: RTL.has(language.code) ? 'rtl' : 'ltr', ...props }, ...children);

/** Searches to try. What each one shows is in ui.js, in the same order. */
const EXAMPLES = ['casa', 'mangiare', 'cancoin', 'книга', 'talo', '大学', 'كتاب', 'noche', 'casa OR haus OR maison', '"noches de verano"'];

/** The language the page is read in: the one in its address, or the first of the browser's that it has. */
const asked = new URLSearchParams(location.search).get('ui');
let ui = [asked, ...navigator.languages.map((l) => l.split('-')[0]), 'en'].find((l) => Object.hasOwn(UI, l));
/** Whether to keep it in the address: not when it's only what the browser asks for. */
let chosenUi = ui === asked;

/** What each card says, in the page's language: English is in postcards.js, the others in files of their own. */
let translations = {};
async function loadTranslations() {
  const wanted = ui;
  const found = wanted === 'en' ? {} : await fetch(`translations/${wanted}.json`).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  if (wanted === ui) translations = found;
}

/** A sentence of the page as nodes, with its {places} filled in. */
const fill = (key, values = {}) => UI[ui][key].split(/\{(\w+)\}/).map((part, i) => (i % 2 ? values[part] : part)).filter((part) => part !== '');
const text = (key, values) => fill(key, values).join('');

/**
 * What a card's language is called, in the page's language where the browser knows it. Croatian and
 * Bosnian cards use the Serbian stemmer, and Malay ones the Indonesian: `as` is their own tag.
 */
function nameOf({ lang, as = lang, name = byCode(lang).name }) {
  if (ui === 'en') return name;
  const known = new Intl.DisplayNames([ui], { type: 'language', fallback: 'none' }).of(as);
  return known ? known[0].toLocaleUpperCase(ui) + known.slice(1) : name;
}
/** Every name a stemmer goes by on the cards: "Serbian, Croatian, Bosnian". */
const namesOf = (lang) => [...new Set([nameOf({ lang }), ...[...rows.values()].filter((c) => c.lang === lang).map(nameOf)])].join(', ');

/** The table, with the package's columns: the text, its stems next to it, and each row's language. */
const cards = defineSearchTable({ name: 'cards', columns: ['place', 'body'] });
const words = defineWordList(cards);
/** The same text as SQLite alone would search it: its default tokenizer, and its English stemmer. */
const ALONE = [
  { name: 'plain', tokenizer: 'unicode61' },
  { name: 'porter', tokenizer: 'porter unicode61' },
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
  const list = el('ul', { className: 'why', dir: RTL.has(ui) ? 'rtl' : 'ltr' });
  const seen = new Set();
  for (const hit of hits) {
    const key = hit.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const stems = stemsOf(language, hit);
    const pair = typed.flatMap((w) => stemsOf(language, w).filter((s) => stems.includes(s)).map((stem) => ({ w, stem })))[0];
    const same = typed.some((w) => w.toLowerCase() === key);
    const word = said('bdi', language, {}, hit);
    list.append(el('li', {}, ...(same ? fill('itself', { hit: word }) : pair ? fill('shares', { hit: word, word: said('bdi', language, {}, pair.w), stem: stemCode(language, pair.stem) }) : fill('written', { hit: word }))));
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
  const item = el('li', { className: 'card', dir: RTL.has(language.code) ? 'rtl' : 'ltr' });
  item.append(
    el('img', { src: `photos/${card.photo}.webp`, alt: card.alt, lang: 'en', width: 600, height: 400, loading: 'lazy', decoding: 'async' }),
    said('h3', language, {}, ...inline(card.place)),
    el('span', { className: 'stamp' }, nameOf(card)),
    said('p', language, { className: 'message', ...(card.as && { lang: card.as }) }, ...inline(card.text)),
  );
  const [meaning, as] = translations[card.photo] ? [translations[card.photo], ui] : ui === (card.as ?? card.lang) ? [] : [card.en, 'en'];
  if (meaning) item.append(said('p', { code: as }, { className: 'translation soft' }, meaning));
  if (hits.length) item.append(whyMatched(language, hits, query));
  if (hits.length) item.classList.add('wide-why');
  return item;
}

let latest = 0;
let last;

async function search({ fix = true, typing = false } = {}) {
  last = { fix, typing };
  const ticket = ++latest;
  const typed = $('q').value;
  const chosen = $('lang').value;
  const within = chosen === 'all' ? languages : [byCode(chosen)];
  const params = new URLSearchParams({ ...(typed.trim() && { q: typed }), ...(chosen !== 'all' && { lang: chosen }), ...(chosenUi && { ui }) });
  history.replaceState(null, '', params.size ? `?${params}` : location.pathname);
  const note = UI[ui].notes[EXAMPLES.indexOf(typed.trim())];
  $('clear').hidden = !typed;

  if (!typed.trim()) {
    const shown = [...rows].filter(([, c]) => chosen === 'all' || c.lang === chosen);
    $('summary').replaceChildren(el('p', {}, text('inBox', { n: shown.length })));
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
  const n = found.length;
  if (corrections.length) {
    const asTyped = el('button', { type: 'button', onclick: () => search({ fix: false }) }, ...fill('instead', { typed: el('bdi', {}, typed) }));
    summary.push(el('p', {}, el('strong', {}, ...fill('foundFor', { query: el('bdi', {}, query), n })), ' ', asTyped));
  } else summary.push(el('p', {}, el('strong', {}, text('found', { n }))));
  // Only for plain words: quotes, OR and exclusions mean other things to SQLite.
  const parsed = parseQuery(typed);
  const isPlain = !/["-]|\bOR\b/.test(typed) && parsed;
  if (note) summary.push(el('p', {}, note));
  if (isPlain && !typing) {
    const [plain, porter] = ALONE.map((t) => countAlone(t.name, typed));
    summary.push(el('p', { className: 'soft' }, text('alone', { plain, porter })));
  }
  if (!n) summary.push(el('p', {}, chosen === 'all' ? text('none') : text('noneIn', { language: namesOf(chosen), any: text('any') })));
  $('summary').replaceChildren(...summary);
  $('cards').replaceChildren(...found.map(({ id }) => cardItem(id, marks, query)));
}

function showStems() {
  const typed = $('stems-text').value;
  const language = byCode($('stems-lang').value);
  Object.assign($('stems-text'), { lang: language.code, dir: RTL.has(language.code) ? 'rtl' : 'ltr' });
  const spans = analyzerFor(language).tokenSpans(typed);
  $('stems').replaceChildren(
    ...spans.slice(0, 60).map((s) => el('li', {}, said('bdi', language, {}, typed.slice(s.start, s.end)), stemCode(language, stemsOf(language, typed.slice(s.start, s.end)).join(' ')))),
  );
}

const SAMPLES = Object.fromEntries(POSTCARDS.map((p) => [p.lang, p.text.split(/(?<=[.。])/)[0]]));

/** A language's name in that language: Español, 日本語. */
function nameIn(code) {
  const name = new Intl.DisplayNames([code], { type: 'language' }).of(code);
  return name[0].toLocaleUpperCase(code) + name.slice(1);
}

/** Puts the page's own words in its language. */
function showUi() {
  document.documentElement.lang = ui;
  document.documentElement.dir = RTL.has(ui) ? 'rtl' : 'ltr';
  document.title = `${text('title')}: fts5-stem`;
  const german = el('i', { lang: 'de' }, 'noch');
  const spanish = el('i', { lang: 'es' }, 'noche');
  const values = {
    stemText: { noche: spanish, noch: german },
    how: { link: el('a', { href: 'https://github.com/mmcintosh/fts5-stem' }, 'fts5-stem') },
    pictures: { link: el('a', { href: 'https://github.com/mmcintosh/fts5-stem/blob/main/examples/playground/PHOTOS.md' }, text('credits')) },
  };
  for (const e of document.querySelectorAll('[data-text]')) e.replaceChildren(...fill(e.dataset.text, values[e.dataset.text]));
  $('clear').ariaLabel = $('clear').title = text('clear');
  $('examples').ariaLabel = text('examples');
}

/** The languages to choose from, named and sorted in the page's language. */
function showLanguages() {
  const options = (codes, name) => codes.map((code) => ({ value: code, textContent: name(code) })).toSorted((a, b) => a.textContent.localeCompare(b.textContent, ui)).map((o) => el('option', o));
  for (const [id, list] of [
    ['lang', [el('option', { value: 'all' }, text('any')), ...options(languages.map((l) => l.code), namesOf)]],
    ['stems-lang', options(every.map((l) => l.code), (lang) => nameOf({ lang }))],
  ]) {
    const chosen = $(id).value;
    $(id).replaceChildren(...list);
    if (chosen) $(id).value = chosen;
  }
}

async function start() {
  $('ui').append(...Object.keys(UI).map((code) => said('option', { code }, { value: code }, nameIn(code))));
  $('ui').value = ui;
  showUi();
  const [sqlite3] = await Promise.all([sqlite3InitModule(), loadTranslations()]);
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

  showLanguages();
  $('stems-lang').value = 'es';
  $('stems-text').value = SAMPLES.es;
  $('examples').append(...EXAMPLES.map((q) => el('li', {}, el('button', { type: 'button', onclick: () => { $('q').value = q; $('lang').value = 'all'; clearTimeout(timer); search(); } }, el('bdi', {}, q)))));

  let timer;
  $('q').addEventListener('input', () => { $('clear').hidden = !$('q').value; clearTimeout(timer); timer = setTimeout(() => search({ typing: true }), 120); });
  $('form').addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(timer); search(); });
  $('clear').addEventListener('click', () => { $('q').value = ''; clearTimeout(timer); search(); $('q').focus(); });
  $('ui').addEventListener('change', async () => {
    ui = $('ui').value;
    chosenUi = true;
    showUi();
    showLanguages();
    await loadTranslations();
    search(last);
  });
  $('lang').addEventListener('change', () => { clearTimeout(timer); search(); });
  $('stems-text').addEventListener('input', showStems);
  $('stems-lang').addEventListener('change', () => { $('stems-text').value = SAMPLES[$('stems-lang').value] ?? ''; showStems(); });

  const params = new URLSearchParams(location.search);
  $('q').value = params.get('q') ?? '';
  if (languages.some((l) => l.code === params.get('lang'))) $('lang').value = params.get('lang');
  for (const id of ['q', 'lang', 'go', 'ui']) $(id).disabled = false;
  showStems();
  await search();
  document.documentElement.dataset.ready = 'true';
}

start().catch((error) => {
  console.error(error);
  $('summary').replaceChildren(el('p', {}, text('failed')));
});

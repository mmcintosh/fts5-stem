// The search page. Results are put in the page as text (textContent), never as HTML.
export const page = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>fts5-stem on D1 (alpha)</title>
<style>
  :root { color-scheme: light dark; --accent: #b4441b; --muted: #777; --hit: #ffe28a; }
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 860px; margin: 2rem auto; padding: 0 1rem; }
  h1 { font-size: 1.4rem; margin: 0 0 .2rem; } h1 small { font-size: .75rem; color: var(--accent); border: 1px solid; border-radius: 4px; padding: 0 .3rem; vertical-align: middle; }
  .sub { color: var(--muted); margin: 0 0 1.2rem; font-size: .9rem; }
  form { display: flex; gap: .5rem; flex-wrap: wrap; }
  input[type=search] { flex: 1 1 18rem; font-size: 1.05rem; padding: .45rem .6rem; }
  select, button { font-size: 1rem; padding: .4rem .6rem; }
  .examples { margin: .8rem 0; font-size: .9rem; } .examples button { font-size: .85rem; margin: .15rem; padding: .15rem .45rem; cursor: pointer; }
  .meta { color: var(--muted); font-size: .85rem; margin: 1rem 0 .4rem; word-break: break-all; }
  .fixed { margin: 1rem 0 .4rem; } .fixed button { font: inherit; padding: 0; border: 0; background: none; color: var(--accent); text-decoration: underline; cursor: pointer; }
  .result { margin: 0 0 1.1rem; } .result h2 { font-size: 1.02rem; margin: 0; } .result p { margin: .15rem 0 0; }
  .lang { font-size: .75rem; color: var(--muted); text-transform: uppercase; margin-left: .4rem; }
  mark { background: var(--hit); color: #000; border-radius: 2px; }
  footer { margin-top: 2.5rem; color: var(--muted); font-size: .8rem; }
</style>
</head>
<body>
<h1>fts5-stem on Cloudflare D1 <small>alpha</small></h1>
<p class="sub" id="status">Snowball stemming for SQLite FTS5: a search for one form of a word finds the others.</p>
<form id="form">
  <input type="search" id="q" placeholder="Search, e.g. noches de verano" autofocus>
  <select id="lang"><option value="all">All languages</option><option value="es">Spanish</option><option value="fr">French</option><option value="hi">Hindi</option></select>
  <select id="mode"><option value="all">all words</option><option value="any">any word</option></select>
  <label><input type="checkbox" id="stop" checked> skip common words</label>
  <label><input type="checkbox" id="prefix" checked> search as you type</label>
  <button>Search</button>
</form>
<div class="examples" id="examples"></div>
<div class="fixed" id="fixed" role="status"></div>
<div class="meta" id="meta"></div>
<div id="results"></div>
<footer>
  Passages: Wikipedia (CC BY-SA 4.0), from the MIRACL dataset (Apache 2.0). Sample questions are MIRACL's.
  Highlighted words are those the query matched, exactly or through their stems. Common words (stop words) are left out of the query unless you untick the box.
  Use "quotes" for a phrase (exact words, no stems), -word or -"a phrase" to leave rows out, and OR between words for either.
  While you type, the last word counts as the start of a word from 3 letters. Words the passages don't have, or hardly have, are replaced by the closest word they do; the last one only once you press Search or type a space. Alpha: not yet tested in production.
</footer>
<script>
const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
const pieces = (parent, list) => { for (const [text, hit] of list) parent.append(hit ? el('mark', text) : document.createTextNode(text)); return parent; };

// typing: the last word may be unfinished, so it counts as the start of a word and isn't corrected.
let latest = 0;
async function run({ push = true, typing = false, fix = true } = {}) {
  const q = $('q').value;
  const params = new URLSearchParams({ q, lang: $('lang').value, mode: $('mode').value, stop: $('stop').checked ? '1' : '0', prefix: $('prefix').checked ? '1' : '0' });
  if (push) history.replaceState(null, '', '?' + params);
  if (!typing) params.set('prefix', '0');
  if (!fix) params.set('fix', '0');
  const ticket = ++latest;
  if (!q.trim()) { $('results').replaceChildren(); $('fixed').replaceChildren(); $('meta').textContent = ''; return; }
  const r = await (await fetch('/api/search?' + params)).json();
  // While typing, an older search can answer after a newer one: show only the newest.
  if (ticket !== latest) return;
  $('results').replaceChildren(); $('fixed').replaceChildren(); $('meta').textContent = '';
  if (r.error) { $('meta').textContent = r.error; return; }
  if (!r.match) { $('meta').textContent = 'No searchable words.'; return; }
  if (r.corrections.length) {
    const asTyped = el('button', r.typed); asTyped.type = 'button'; asTyped.onclick = () => { clearTimeout(timer); run({ fix: false }); };
    $('fixed').append('Showing results for ', el('strong', r.q), '. Search for ', asTyped, ' instead.');
  }
  $('meta').textContent = r.results.length + ' results, ' + (r.ms ?? 0).toFixed(1) + ' ms in D1, ' + r.rowsRead + ' rows read' + (r.correcting.rowsRead ? ' (checking the spelling: ' + r.correcting.ms.toFixed(1) + ' ms, ' + r.correcting.rowsRead + ' rows)' : '') + '. MATCH ' + r.match;
  for (const x of r.results) {
    const div = el('div', undefined, 'result');
    const h = pieces(el('h2'), x.title); h.append(el('span', x.lang, 'lang'));
    div.append(h, pieces(el('p'), x.body));
    $('results').append(div);
  }
}
$('form').addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(timer); run(); });
let timer;
$('q').addEventListener('input', () => { if (!$('prefix').checked) return; clearTimeout(timer); timer = setTimeout(() => run({ typing: true }), 150); });

const params = new URLSearchParams(location.search);
for (const k of ['q', 'lang', 'mode']) if (params.get(k)) $(k).value = params.get(k);
if (params.get('stop') === '0') $('stop').checked = false;
if (params.get('prefix') === '0') $('prefix').checked = false;
if (params.get('q')) run({ push: false });

fetch('/api/status').then((r) => r.json()).then((s) => {
  const n = Object.entries(s.passages || {}).map(([l, c]) => c.toLocaleString() + ' ' + l).join(', ');
  $('status').textContent = 'Snowball stemming for SQLite FTS5: a search for one form of a word finds the others. ' +
    (n ? 'Passages: ' + n + '. ' : '') + (s.words ? 'Word list: ' + s.words.toLocaleString() + ' words. ' : '') + 'Index: ' + s.index + ', ' + s.analyzer + '.';
});
fetch('/api/examples').then((r) => r.json()).then((list) => {
  if (!list.length) return;
  const box = $('examples'); box.append('Try: ');
  for (const { lang, question } of list.slice(0, 1000)) {
    const b = el('button', question); b.type = 'button'; b.title = lang;
    b.onclick = () => { $('q').value = question; $('lang').value = lang; $('mode').value = 'any'; run(); };
    box.append(b);
  }
});
</script>
</body>
</html>
`;

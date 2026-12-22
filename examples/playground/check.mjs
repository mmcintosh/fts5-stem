// Opens the built page in headless Chrome, with the headers Cloudflare will send, and tries it.
//   node build.mjs && node check.mjs            (--serve [port] keeps it running to look at instead)
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { POSTCARDS } from './src/postcards.js';
import { UI } from './src/ui.js';

const DIST = path.join(import.meta.dirname, 'dist');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.json': 'application/json', '.wasm': 'application/wasm', '.webp': 'image/webp' };
const HEADERS = Object.fromEntries(fs.readFileSync(path.join(DIST, '_headers'), 'utf8').split('\n').filter((l) => l.startsWith('  ')).map((l) => l.trim().split(/: (.*)/).slice(0, 2)));
const server = http.createServer((req, res) => {
  const name = path.normalize(new URL(req.url, 'http://localhost').pathname).replace(/\/$/, '/index.html');
  const file = path.join(DIST, name);
  if (!file.startsWith(DIST + path.sep) || !TYPES[path.extname(name)] || !fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { ...HEADERS, 'content-type': TYPES[path.extname(name)] }).end(fs.readFileSync(file));
});
const serve = process.argv.indexOf('--serve');
await new Promise((done) => server.listen(serve > 0 ? Number(process.argv[serve + 1] ?? 8797) : 0, '127.0.0.1', done));
const url = `http://127.0.0.1:${server.address().port}/`;

if (serve > 0) console.log(url);
else {
  const browser = await chromium.launch({ channel: 'chrome' });
  let failed = 0;
  const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  };
  // Each picture has a row in PHOTOS.md, and carries the same source, and its terms, inside the file.
  const rows = Object.fromEntries([...fs.readFileSync(path.join(import.meta.dirname, 'PHOTOS.md'), 'utf8').matchAll(/^\| ([a-z]+-\d+) \|.*?\]\((https:[^)]+)\)/gm)].map((m) => [`${m[1]}.webp`, m[2]]));
  const photos = fs.readdirSync(path.join(DIST, 'photos'));
  const xmp = (file) => fs.readFileSync(path.join(DIST, 'photos', file), 'utf8').replaceAll('&amp;', '&').replaceAll('&#39;', "'");
  check('every picture is credited in PHOTOS.md, and nothing else is', Object.keys(rows).sort(), photos.toSorted());
  check('every picture carries its source and terms', photos.filter((file) => !(xmp(file).includes(`<dc:source>${rows[file]}<`) && xmp(file).includes('<dc:rights>'))), []);
  // Each language of the page has every sentence, with the same places to fill in.
  const shape = (ui) => Object.entries(ui).map(([key, v]) => [key, Array.isArray(v) ? v.length : (v.match(/\{\w+\}/g) ?? []).sort()]);
  check('the page is complete in each of its languages', Object.keys(UI).filter((l) => JSON.stringify(shape(UI[l])) !== JSON.stringify(shape(UI.en))), []);
  // Each of them also has every card, except the cards already in that language.
  const cardsIn = (l) => Object.keys(JSON.parse(fs.readFileSync(path.join(DIST, 'translations', `${l}.json`), 'utf8'))).sort();
  check('every card is translated into each of them', Object.keys(UI).filter((l) => l !== 'en' && cardsIn(l).join() !== POSTCARDS.filter((c) => (c.as ?? c.lang) !== l).map((c) => c.photo).sort().join()), []);
  try {
    const page = await browser.newPage({ locale: 'en-GB' });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.goto(url);
    await page.waitForSelector('html[data-ready]', { timeout: 30_000 });
    const marks = () => page.$$eval('.card mark', (list) => list.map((m) => m.textContent));
    const search = async (q, lang = 'all') => {
      await page.selectOption('#lang', lang);
      await page.fill('#q', q);
      await page.press('#q', 'Enter');
      await page.waitForFunction((want) => new URLSearchParams(location.search).get('q') === want, q);
      await page.waitForTimeout(200); // past the search that typing itself starts
      return marks();
    };
    check('every card is shown at first', await page.$$eval('.card', (l) => l.length), 140);
    check('every card has a picture that loads, and says what it shows', await page.$$eval('.card img', (l) => Promise.all(l.map((i) => { i.loading = 'eager'; return i.decode().then(() => i.naturalWidth === 600 && i.alt.length > 5, () => false); }))).then((l) => [l.length, l.every(Boolean)]), [140, true]);
    check('casa, in four languages', (await search('casa')).toSorted(), ['casa', 'casa', 'casas', 'casas', 'casas', 'case']);
    check('a typo is corrected', await search('cancoin'), ['canción']);
    check('and can be searched as typed', await page.click('#summary button').then(() => page.waitForTimeout(100)).then(marks), []);
    check('книга', await search('книга'), ['книгу', 'книгу']);
    check('大学', await search('大学'), ['大学']);
    check('noche in any language', (await search('noche')).toSorted(), ['noch', 'noches']);
    check('noche in Spanish', await search('noche', 'es'), ['noches']);
    check('a phrase', (await search('"noches de verano"')).join(' '), 'noches de verano');
    check('what is typed stays text', [await search('<b>cancoin</b>'), await page.$eval('#summary button', (e) => e.textContent), await page.$$eval('#summary b', (l) => l.length)], [[], 'Search for <b>cancoin</b> instead', 0]);
    check('the search can be cleared', await page.click('#clear').then(() => page.waitForTimeout(100)).then(() => page.evaluate(() => [document.querySelector('#q').value, document.querySelectorAll('.card').length, document.activeElement.id, document.querySelector('#clear').hidden])), ['', 140, 'q', true]);
    await page.fill('#q', 'casa');
    await page.click('#go');
    await page.waitForTimeout(200);
    check('the Search button searches', (await marks()).length, 6);
    const heading = () => page.evaluate(() => [document.documentElement.lang, document.documentElement.dir, document.querySelector('h1').textContent, new URLSearchParams(location.search).get('ui'), document.querySelectorAll('.card mark').length]);
    for (const l of ['ar', 'es']) {
      await page.selectOption('#ui', l);
      await page.waitForTimeout(200);
      check(`the page in ${l}, with the search kept`, await heading(), [l, l === 'ar' ? 'rtl' : 'ltr', UI[l].title, l, 6]);
    }
    check('and the cards translated, but for the Spanish ones', await page.$$eval('.card .translation', (l) => [l.length, l.every((e) => e.lang === 'es')]), [4, true]);
    await page.reload();
    await page.waitForSelector('html[data-ready]');
    check('and after a reload', await heading(), ['es', 'ltr', UI.es.title, 'es', 6]);
    await page.selectOption('#ui', 'en');
    const german = await browser.newPage({ locale: 'de-AT' });
    await german.goto(url);
    await german.waitForSelector('html[data-ready]');
    check('the page starts in the browser’s language', await german.evaluate(() => [document.documentElement.lang, location.search]), ['de', '']);
    await page.selectOption('#stems-lang', 'es');
    await page.fill('#stems-text', 'noches');
    check('stems', await page.$$eval('#stems li', (l) => l.map((e) => e.textContent)), ['nochesesnoch']);
    check('no errors on the page', errors, []);
  } finally {
    await browser.close();
    server.close();
  }
  if (failed) process.exitCode = 1;
}

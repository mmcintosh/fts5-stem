// What check() in worker.mjs must return, for one database. Shared by the Miniflare test
// (workerd.mjs) and the check against real D1 (examples/d1-demo/check.mjs).
export const expectations = (db) => [
  ['every stem is one FTS5 token', db.split, []],
  ['a Spanish query matches the Spanish row', db.spanish, ['Las noches de verano son largas']],
  ['a Hindi query matches the Hindi row', db.hindi, ['मैंने किताबें पढ़ीं']],
  ["a German query doesn't match Spanish stems", db.german, []],
  ['hostile input is quoted, not parsed', db.hostile, ['Las noches de verano son largas']],
  ['the highlighter marks stemmed words', db.highlight, ['noches', 'किताबें']],
  ['an empty index is stale, a recorded one is current', [db.staleBefore, db.staleAfter], [true, false]],
  ['an analyzer upgrade is detected, and the stems rebuilt', db.rebuild, ['stems', 4, 'current']],
];

// What check() in worker.mjs must return, for one database. Shared by the Miniflare test
// (workerd.mjs) and the check against real D1 (examples/d1-demo/check.mjs).
export const expectations = (db) => [
  ['every stem is one FTS5 token', db.split, []],
  ['a Spanish query matches the Spanish row', db.spanish, ['Las noches de verano son largas']],
  ['a Hindi query matches the Hindi row', db.hindi, ['मैंने किताबें पढ़ीं']],
  ["a German query doesn't match Spanish stems", db.german, []],
  ['hostile input is quoted, not parsed', db.hostile, ['Las noches de verano son largas']],
  ['the highlighter marks stemmed words', db.highlight, ['noches', 'किताबें']],
  ['synonyms find a row, and are marked', db.synonyms, [['Las noches de verano son largas'], ['Las noches de verano son largas'], ['noches']]],
  ['an empty index is stale, a recorded one is current', [db.staleBefore, db.staleAfter], [true, false]],
  ['an analyzer upgrade is detected, and upgrade() rebuilds the stems', db.rebuild, ['stems', 'stems', 4, 'current']],
  ['the word list corrects typos, in the spelling of the rows', db.corrected, [
    'noches verano largas xxxxxx yyyyyy किताबें',
    'sommer',
    [],
    ['Die Nächte im Sommer'],
  ]],
  ['Chinese, Japanese and Thai are found and marked by word', db.unspaced, [
    [['zh', '米兰', '球员']],
    [['zh', '北京大学']],
    [['ja', '東京']],
    [['th', 'น้ำ']],
    [['th', 'โรงเรียน']],
    [],
  ]],
  ['a table created by a migration is current', db.migration, { status: 'current', rows: 0, more: false }],
  ['a row inserted again replaces the one there, and deleteSql() removes it', db.replaced, [[], ['Una playa larga'], []]],
];

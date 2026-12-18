// Albanian: AlbanianAnalyzer's chain after its tokenizer, ported to JavaScript from Apache Lucene's main branch at
// commit 3de32d448b6b7ee6e1c3b5efd2a80f93acc7361a (Albanian is in no release yet): LowerCaseFilter
// (CharacterUtils.toLowerCase), sq/AlbanianNormalizationFilter with sq/AlbanianNormalizer and sq/cwords.txt, then
// sq/AlbanianLightStemFilter with sq/AlbanianLightStemmer and util/StemmerUtil. Stop words are left to this package.
// Lucene is Copyright The Apache Software Foundation and licensed under the Apache License, Version 2.0
// (LICENSE.apache, NOTICE); this port is a derivative work under the same licence.
// The analyzer passes stem() one word, as src/normalize.ts finds and lowercases it; Lucene's own lowercasing,
// with Java 21's tables, runs again here. tools/vendor-ported.mjs checks the port against Lucene itself.
// tools/vendor-ported.mjs writes the data block from cwords.txt; don't edit it by hand.

// BEGIN GENERATED
// cwords.txt: whole words, and prefixes (the entries ending in *).
const KEEP_C_WORDS = "ca ces ec";
const KEEP_C_PREFIXES = "ac aleanc ardhac aristokrac arroganc artific avanc balanc bishtalec bubrrec buburrec cak caq cek celsius cement cen cent cep cigar cik cil cinik cip cirk cit civ cj cof cop cub cuc cun cy definic denonc distanc divergjenc divorc ec eksperienc ekzistenc elokuenc emoc esenc evidenc financ forc frikac gac garanc gjithsec grac grimc grindavec grupac informac inic injoranc instituc jac kapac kaperc kapric karkalec kec kepuc kerc kompetenc komunikac konc konferenc konkurenc koprrac korrupc kulminac lec legjislac lic mac mburrac mburravec memec menstruac misticiz mosekzistenc nac ngac ngec ngushtic operac pac pakic palc parac pelc percak perce perci percj perco perforc peripec perroc pertac pic pozic prec prezenc princ proc profec prostituc rac rec rezidenc rezistenc rrenac sakrific sec sekrec shkenc shumic shurdhememec shurdhmemec spec superstic supremac tendenc tepric tradic";
// END GENERATED

import { lowerCase, toLowerCase } from './java-char.js';

// ---- AlbanianNormalizer, on an array of UTF-16 units (one-unit strings) standing in for the char buffer.

const keepWords = new Set(KEEP_C_WORDS.split(' '));
const keepPrefixes = new Set(KEEP_C_PREFIXES.split(' '));

// keepsC: the lowercased, ë-folded token (Character.toLowerCase(char): per UTF-16 unit, so surrogates stay) is a word
// of cwords.txt, or one of its prefixes is a prefix of the token that reaches past the token's first c.
function keepsC(s) {
  const first = s.findIndex((c) => c === 'c' || c === 'C');
  if (first < 0) return false;
  const key = s
    .map((c) => {
      const ch = String.fromCharCode(toLowerCase(c.charCodeAt(0)));
      return ch === 'ë' ? 'e' : ch;
    })
    .join('');
  if (keepWords.has(key)) return true;
  for (let k = first + 1; k <= key.length; k++) if (keepPrefixes.has(key.slice(0, k))) return true;
  return false;
}

const FOLD = {
  'ë': 'e', 'ê': 'e', 'é': 'e', 'Ë': 'E', 'Ê': 'E', 'É': 'E', 'ç': 'q', 'Ç': 'Q',
  'â': 'a', 'á': 'a', 'Â': 'A', 'Á': 'A', 'î': 'i', 'í': 'i', 'Î': 'I', 'Í': 'I',
  'ô': 'o', 'ó': 'o', 'Ô': 'O', 'Ó': 'O', 'û': 'u', 'ú': 'u', 'Û': 'U', 'Ú': 'U',
};
const COMBINING = new Set(['̈', '̧', '̂', '́']); // diaeresis, cedilla, circumflex, acute
const APOSTROPHES = new Set(["'", '’', 'ʼ']);

function normalize(s) {
  const keepC = keepsC(s);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (FOLD[c] !== undefined) s[i] = FOLD[c];
    else if (c === 'c') { if (!keepC) s[i] = 'q'; }
    else if (c === 'C') { if (!keepC) s[i] = 'Q'; }
    else if (COMBINING.has(c)) { s.splice(i, 1); i--; }
    else if (APOSTROPHES.has(c)) {
      if (i === 1 && s.length > 2) { s.splice(0, 2); i = -1; } // an elided article or pronoun: t'i, s'ka
      else { s.splice(i, 1); i--; }
    }
  }
  return s.join('');
}

// ---- AlbanianLightStemmer, on strings (String.endsWith compares UTF-16 units as StemmerUtil.endsWith does).

const MINIMUM_STEM_LENGTH = 3;
const INFLECTIONS = (
  'uakeshim uakeshin uakeshit oheshim oheshin oheshit uakesha uakeshe ofshim ofshin ofshit ohesha oheshe ohuni uakesh ' +
  'uakemi uakeni ojshim ojshit ojshin ofsha ofshe ofshi ojsha ojshe uajme uajne ohemi oheni jeve uani uakam uakan enjve ' +
  'enjsh eshim eshin eshit ohesh injve injsh erave erash llare jave jash onim onin onit onte ojme ojne ejme ejne shim shin ' +
  'shit ofte ofsh ohem ohet ohen ohej esha eshe jesh injt llar erat uaka uake enjt eve ave ive ine esh ash ish era eva yer ' +
  'jes jet jen jat inj enj uaj uam uat uan uar ova ove oje oja oni osh ohu nim nin nit oft sha she shi et it ut at in un ' +
  'en es ve on oj oi ov ur je ja em ej se te sh ni t s i u a e o'
).split(' ');
const DERIVATIONS = 'shme shem isht shm ues tar tor ist im je'.split(' ');

const isVowel = (c) => 'aeiouy'.includes(c) && c.length === 1;
const DIGRAPHS = new Set(['dh', 'sh', 'th', 'xh', 'zh', 'gj', 'nj', 'll', 'rr']);
// isConsonantCluster(s, len): only when len is 3, on the buffer's first three units.
const isConsonantCluster = (s, len) =>
  len === 3 && (DIGRAPHS.has(s[0] + s[1]) ? !isVowel(s[2]) : s[1] === 'g' && s[2] === 'j' && !isVowel(s[0]));
const takesSyncope = (c) => c.length === 1 && 'bdfghjkmptv'.includes(c);
const dropsFinalM = (c) => c.length === 1 && 'bdgklnprst'.includes(c);

function isInflection(s, suffix) {
  const stemLen = s.length - suffix.length;
  const before = s[stemLen - 1];
  const stem = s.slice(0, stemLen);
  switch (suffix) {
    case 'et':
      if (isConsonantCluster(s, stemLen)) return false;
      return !(s.length >= 8 && s.endsWith('itet')) || s.endsWith('itetet');
    case 'at':
    case 'it':
      return !isConsonantCluster(s, stemLen);
    case 've':
      return !isVowel(before);
    case 'se':
      return before === 'i';
    case 's':
      return before === 'i' && s.length >= 5;
    case 'ive':
      return before !== 't' && !(before === 's' && s[stemLen - 2] !== 'e');
    case 'nim':
    case 'nin':
    case 'nit':
    case 'ni':
      return !isVowel(before);
    case 'sh':
    case 'sha':
    case 'she':
    case 'shi':
    case 'shim':
    case 'shin':
    case 'shit':
      return !isVowel(before) && before !== 'f';
    case 'ut':
      return before === 'k' || before === 'g' || before === 'h' || isVowel(before);
    case 'em':
      return !s.endsWith('izem');
    case 'te':
    case 't':
      return before === 'q' || stem.endsWith('gj') || stem.endsWith('uj');
    case 'enj':
    case 'enjt':
    case 'enjve':
    case 'enjsh':
      return !(before === 'r' && s[stemLen - 2] !== 'r');
    default:
      return true;
  }
}

const isDerivation = (s, suffix) => suffix !== 'tor' || s[s.length - 4] === 'e';

function removeLongest(s, suffixes, inflection) {
  for (const suffix of suffixes) {
    if (
      s.length - suffix.length >= MINIMUM_STEM_LENGTH &&
      s.endsWith(suffix) &&
      (inflection ? isInflection(s, suffix) : isDerivation(s, suffix))
    ) return s.slice(0, s.length - suffix.length);
  }
  return s;
}

function removeInflections(s) {
  let before;
  do {
    before = s.length;
    s = removeLongest(s, INFLECTIONS, true);
  } while (s.length < before);
  return s;
}

// AlbanianLightStemmer.normalize: the stem alternations.
function normalizeStem(s) {
  let len = s.length;
  if (len >= 4 && s[len - 1] === 'm' && dropsFinalM(s[len - 2])) s = s.slice(0, --len);
  if (len >= 4 && (s.endsWith('er') || s.endsWith('el')) && takesSyncope(s[len - 3])) {
    s = s.slice(0, len - 2) + s[len - 1];
    len--;
  } else if (len >= 5 && s.endsWith('err') && takesSyncope(s[len - 4])) {
    s = `${s.slice(0, len - 3)}rr`;
    len--;
  }
  if (len >= 6 && s.endsWith('izem')) {
    s = `${s.slice(0, len - 2)}m`;
    len--;
  }
  if (len >= 4 && (s.endsWith('gj') || s.endsWith('nj'))) s = s.slice(0, --len);
  else if (len >= 3 && s[len - 1] === 'q' && !isConsonantCluster(s, len)) s = `${s.slice(0, len - 1)}k`;
  else if (len >= 5 && s.endsWith('ull')) {
    s = `${s.slice(0, len - 3)}uj`;
    len--;
  }
  return s;
}

function lightStem(s) {
  if (s.length < 3) return s;
  let before;
  do {
    before = s.length;
    if (s.length >= 4) {
      let unstripped;
      do {
        unstripped = s.length;
        s = removeInflections(s);
        s = removeLongest(s, DERIVATIONS, false);
      } while (s.length < unstripped);
    }
    s = normalizeStem(s);
  } while (s.length < before);
  return s;
}

export function stem(word) {
  return lightStem(normalize(lowerCase(word).split('')));
}

/** The chain's parts on their own, for Lucene's tests of each (test/ported.test.ts). */
export const parts = {
  normalize: (word) => normalize(word.split('')),
  stem: (word) => lightStem(word),
  analyzerNormalize: (word) => normalize(lowerCase(word).split('')),
};

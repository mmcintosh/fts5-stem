// Short searches, as a search box gets them: each question's N longest words, stop words left out,
// kept in the question's order (the same pick as the compound-splitting study on issue #1). For
// embed.mjs and rank.mjs with SHORT=N. A question with fewer than N such words is left out.
import { createAnalyzer, stopWordKey } from '../../dist/index.js';

export function shortQuery(text, language, stopWords, n) {
  const analyzer = createAnalyzer(language);
  const stops = new Set([...(stopWords ?? [])].map(stopWordKey));
  const words = [...new Set(analyzer.tokenSpans(text).map((s) => s.text.toLowerCase()))].filter((w) => !stops.has(stopWordKey(w)));
  if (words.length < n) return null;
  const chosen = new Set(
    words
      .map((w, i) => [w, i])
      .sort((a, b) => b[0].length - a[0].length || a[1] - b[1])
      .slice(0, n)
      .map(([w]) => w),
  );
  return words.filter((w) => chosen.has(w)).join(' ');
}

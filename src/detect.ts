import { findLanguage } from './analyzer';
import type { Languages } from './search';
import type { Language } from './language';

/** What {@link pickLanguages} chooses from, and how sure it must be. */
export interface PickLanguagesOptions {
  /** The languages to choose from: the ones your table's rows are in. */
  languages: readonly Language[];
  /**
   * How far the best language's score must be ahead of the second's for it to be used alone.
   * Default 0.1, for scores from 0 to 1, as measured with ELD: from 0.05 to 0.15, search quality
   * stayed within 0.003 nDCG@10. Check it for a detector whose scores are scaled differently.
   */
  margin?: number;
  /**
   * What to use when no language is far enough ahead. Default: all of `languages`, which suits a
   * query. For a row, the site's or the field's main language may suit better; null means exact
   * matching only.
   */
  fallback?: Languages;
}

/**
 * The languages to search or index a text in, from a language detector's scores: the best one if it
 * is clearly ahead, or else the fallback. The package has no detector; bring one that gives each
 * language a score, higher for more likely.
 *
 * ```ts
 * import { eld } from 'eld/medium';
 * const languages = [english, spanish, german];
 * const match = docs.match(q, pickLanguages(eld.detect(q).getScores(), { languages }));
 * ```
 *
 * The scores are keyed by language tag, read as {@link findLanguage} does (`pt-BR` and `pt` are
 * both Portuguese). Languages not in `languages` are ignored, and so are scores that aren't finite.
 */
export function pickLanguages(
  scores: Readonly<Record<string, number>> | null | undefined,
  { languages, margin = 0.1, fallback = languages }: PickLanguagesOptions,
): readonly Language[] {
  if (!Number.isFinite(margin) || margin < 0) throw new RangeError(`margin must be finite and not negative, got ${margin}`);
  let best: Language | undefined;
  let bestScore = Number.NEGATIVE_INFINITY;
  let secondScore = Number.NEGATIVE_INFINITY;
  for (const [tag, score] of Object.entries(scores ?? {})) {
    const language = findLanguage(tag, languages);
    if (!language || !Number.isFinite(score)) continue;
    if (score > bestScore) {
      // Two tags of one language (nb and nn) don't compete with each other.
      if (language !== best) secondScore = bestScore;
      best = language;
      bestScore = score;
    } else if (language !== best && score > secondScore) {
      secondScore = score;
    }
  }
  if (best && bestScore > secondScore && bestScore - secondScore >= margin) return [best];
  if (!fallback) return [];
  return Array.isArray(fallback) ? (fallback as readonly Language[]) : [fallback as Language];
}

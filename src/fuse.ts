/** How {@link fuseRankings} combines the lists. */
export interface FuseRankingsOptions {
  /**
   * The constant in each list's term, 1 / (k + rank): the larger it is, the less a first place
   * outweighs a tenth. Default 60, as in Elasticsearch and OpenSearch, and in Cormack, Clarke and
   * Büttcher's paper (SIGIR 2009), which found the choice not critical.
   */
  k?: number;
  /** One weight per list, multiplying its terms. Default 1 for each. */
  weights?: readonly number[];
  /** The most results to return. Default: every id in any list. */
  limit?: number;
}

/** One id in the merged ranking, from {@link fuseRankings}. */
export interface FusedResult<Id extends string | number> {
  /** The id, as the lists gave it. */
  readonly id: Id;
  /** The sum, over the lists the id is in, of weight / (k + rank). */
  readonly score: number;
  /** Its rank in each list, from 1, in the order the lists were given: null where it's missing. */
  readonly ranks: readonly (number | null)[];
}

/**
 * Merges ranked lists of ids, best first, into one ranking, by reciprocal rank fusion: each id
 * scores weight / (k + rank) in each list it's in, and the scores add up. An id missing from a list
 * gets nothing from it. Only ranks count, not the lists' own scores, so lists from different
 * engines merge without being put on one scale: an FTS5 search's rowids and a vector index's
 * nearest neighbours, for hybrid search.
 *
 * ```ts
 * import { fuseRankings } from 'fts5-stem';
 *
 * const keyword = (await env.DB.prepare(`SELECT rowid FROM docs_fts WHERE ${docs.matchSql()} ORDER BY ${docs.orderBySql()} LIMIT 100`)
 *   .bind(match).all()).results.map((r) => String(r.rowid));
 * const vector = (await env.VECTORS.query(embedding, { topK: 100 })).matches.map((m) => m.id);
 * const results = fuseRankings([keyword, vector], { weights: [0.25, 1], k: 10, limit: 20 }); // [{ id, score, ranks }, …]
 * ```
 *
 * The keyword list weighs 0.25 there: with a strong embedding model (`bge-m3`, on MIRACL in three
 * languages), equal weights did worse than the vector list alone, and 0.25 with k 10 never did
 * significantly.
 * See the README's "Hybrid search".
 *
 * An id is compared as it is, so a list of numbers and a list of strings never share one: convert
 * one side first (`String(rowid)`, as above). The lists must hold ids of one type, or this throws a
 * TypeError. An id repeated in a list counts once, at its first place, and the ids after it keep
 * their places. A list weighted 0 adds nothing to the scores, but its ids are still returned.
 *
 * Ties go to the id with the better rank in any list, then to the one that came first, in the
 * first list it's in. So at equal weights, list order decides between an id ranked 3rd in one list
 * only and one ranked 3rd in the other only: put first the list you trust more.
 *
 * Throws a RangeError for a `k` below 0, weights that aren't one per list or are below 0, or a
 * `limit` that isn't a whole number from 1.
 */
export function fuseRankings<Id extends string | number>(
  lists: readonly (readonly Id[])[],
  options: FuseRankingsOptions = {},
): FusedResult<Id>[] {
  const { k = 60, weights, limit } = options;
  if (!(Number.isFinite(k) && k >= 0)) throw new RangeError(`k must be a number from 0, got ${k}`);
  if (weights !== undefined) {
    if (weights.length !== lists.length) {
      throw new RangeError(`weights must have one weight per list: ${weights.length} weights, ${lists.length} lists`);
    }
    for (const w of weights) if (!(Number.isFinite(w) && w >= 0)) throw new RangeError(`weights must be numbers from 0, got ${w}`);
  }
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1)) {
    throw new RangeError(`limit must be a positive integer, got ${limit}`);
  }

  interface Entry {
    id: Id;
    terms: number[];
    ranks: (number | null)[];
    best: number;
    order: number;
  }
  const entries = new Map<Id, Entry>();
  let type: string | undefined;
  lists.forEach((list, i) => {
    const weight = weights?.[i] ?? 1;
    list.forEach((id, index) => {
      const t = typeof id;
      if (t !== 'string' && t !== 'number') throw new TypeError(`ids must be strings or numbers, got ${t}`);
      if (type === undefined) type = t;
      else if (t !== type) throw new TypeError(`ids must all be strings or all numbers: ${JSON.stringify(id)} is a ${t}`);
      let entry = entries.get(id);
      if (!entry) {
        entry = { id, terms: [], ranks: lists.map(() => null), best: Infinity, order: entries.size };
        entries.set(id, entry);
      }
      if (entry.ranks[i] !== null) return;
      const rank = index + 1;
      entry.ranks[i] = rank;
      entry.terms.push(weight / (k + rank));
      entry.best = Math.min(entry.best, rank);
    });
  });

  // Each id's terms added largest first, so ids with the same terms, from different lists, get
  // exactly the same score: added in list order, floating point could make them differ.
  const scored = [...entries.values()].map((e) => ({ ...e, score: e.terms.sort((a, b) => b - a).reduce((s, t) => s + t, 0) }));
  scored.sort((a, b) => b.score - a.score || a.best - b.best || a.order - b.order);
  return scored.slice(0, limit ?? scored.length).map(({ id, score, ranks }) => ({ id, score, ranks }));
}

// fuseRankings: reciprocal rank fusion of ranked id lists, checked against the formula by hand and
// against a brute-force version on random lists.
import { describe, expect, it } from 'vitest';
import { fuseRankings } from '../src/index';

describe('fuseRankings', () => {
  it('scores each id 1 / (60 + rank) in each list it is in, and sorts by the sum', () => {
    const fused = fuseRankings([
      ['a', 'b', 'c'],
      ['c', 'a', 'd'],
    ]);
    expect(fused.map((r) => r.id)).toEqual(['a', 'c', 'b', 'd']);
    expect(fused[0]).toEqual({ id: 'a', score: 1 / 61 + 1 / 62, ranks: [1, 2] });
    expect(fused[1]).toEqual({ id: 'c', score: 1 / 63 + 1 / 61, ranks: [3, 1] });
    expect(fused[2]).toEqual({ id: 'b', score: 1 / 62, ranks: [2, null] });
    expect(fused[3]).toEqual({ id: 'd', score: 1 / 63, ranks: [null, 3] });
  });

  it('takes k, weights and limit', () => {
    const fused = fuseRankings([[1, 2], [2, 1]], { k: 0, weights: [3, 1] });
    expect(fused).toEqual([
      { id: 1, score: 3 + 1 / 2, ranks: [1, 2] },
      { id: 2, score: 3 / 2 + 1, ranks: [2, 1] },
    ]);
    expect(fuseRankings([['a', 'b', 'c']], { limit: 2 }).map((r) => r.id)).toEqual(['a', 'b']);
    expect(fuseRankings([['a']], { weights: [0] })).toEqual([{ id: 'a', score: 0, ranks: [1] }]);
  });

  it('breaks ties by the best rank in any list, then by first appearance', () => {
    // Each first once and second once: equal sums and equal best ranks, so the first to appear wins.
    expect(fuseRankings([['x', 'y'], ['y', 'x']]).map((r) => r.id)).toEqual(['x', 'y']);
    expect(fuseRankings([['y', 'x'], ['x', 'y']]).map((r) => r.id)).toEqual(['y', 'x']);
    // With k = 0, p and r score 1/1 and q scores 1/2 + 1/2: q's best rank is 2, so it comes last,
    // although it appears before r.
    expect(fuseRankings([['p', 'q'], ['r', 'q']], { k: 0 }).map((r) => r.id)).toEqual(['p', 'r', 'q']);
  });

  it('ties exactly over three or more lists, whatever order the terms come in', () => {
    // x, y and z each have ranks 1, 2 and 3, in a different list each: equal sums, so the first to
    // appear wins, at every k (added in list order, floating point would split them at some).
    for (let k = 0; k <= 100; k++) {
      const fused = fuseRankings([['x', 'y', 'z'], ['y', 'z', 'x'], ['z', 'x', 'y']], { k });
      expect(fused.map((r) => r.id)).toEqual(['x', 'y', 'z']);
      expect(new Set(fused.map((r) => r.score)).size).toBe(1);
    }
  });

  it('returns every id when the limit is larger than the lists', () => {
    expect(fuseRankings([['a'], ['b']], { limit: 10 }).map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('counts a repeated id once, at its first place, and keeps the places after it', () => {
    expect(fuseRankings([['a', 'b', 'a', 'c']])).toEqual([
      { id: 'a', score: 1 / 61, ranks: [1] },
      { id: 'b', score: 1 / 62, ranks: [2] },
      { id: 'c', score: 1 / 64, ranks: [4] },
    ]);
  });

  it('handles no lists, empty lists and one list', () => {
    expect(fuseRankings([])).toEqual([]);
    expect(fuseRankings([[], []])).toEqual([]);
    expect(fuseRankings([[], ['a']])).toEqual([{ id: 'a', score: 1 / 61, ranks: [null, 1] }]);
  });

  it('throws on ids of two types, which would never match', () => {
    expect(() => fuseRankings<string | number>([[1, 2], ['1', '2']])).toThrow(TypeError);
    expect(() => fuseRankings<string | number>([['a', 1]])).toThrow(/all be strings or all numbers/);
    expect(() => fuseRankings([[{} as unknown as string]])).toThrow(/strings or numbers/);
  });

  it('throws on bad options', () => {
    expect(() => fuseRankings([['a']], { k: -1 })).toThrow(RangeError);
    expect(() => fuseRankings([['a']], { k: Number.NaN })).toThrow(RangeError);
    expect(() => fuseRankings([['a']], { weights: [1, 1] })).toThrow(/one weight per list/);
    expect(() => fuseRankings([['a']], { weights: [-1] })).toThrow(RangeError);
    expect(() => fuseRankings([['a']], { limit: 0 })).toThrow(RangeError);
    expect(() => fuseRankings([['a']], { limit: 1.5 })).toThrow(RangeError);
  });

  it('matches a brute-force fusion on random lists', () => {
    let seed = 42;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    for (let trial = 0; trial < 300; trial++) {
      const lists = Array.from({ length: 1 + rand(4) }, () => Array.from({ length: rand(30) }, () => rand(40)));
      const weights = lists.map(() => rand(5));
      const k = rand(100);
      const fused = fuseRankings(lists, { k, weights });
      const want = new Map<number, number>();
      const ranks = new Map<number, (number | null)[]>();
      lists.forEach((list, i) => {
        const seen = new Set<number>();
        list.forEach((id, index) => {
          if (seen.has(id)) return;
          seen.add(id);
          want.set(id, (want.get(id) ?? 0) + (weights[i] ?? 0) / (k + index + 1));
          if (!ranks.has(id)) ranks.set(id, lists.map(() => null));
          (ranks.get(id) ?? [])[i] = index + 1;
        });
      });
      expect(fused.length).toBe(want.size);
      for (const r of fused) {
        expect(r.score).toBeCloseTo(want.get(r.id) ?? Number.NaN, 12);
        expect(r.ranks).toEqual(ranks.get(r.id));
      }
      for (let i = 1; i < fused.length; i++) expect((fused[i - 1]?.score ?? 0) >= (fused[i]?.score ?? 0)).toBe(true);
    }
  });
});

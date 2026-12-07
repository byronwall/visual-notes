import { describe, expect, it } from "vitest";
import { compareRank, rankBetween, ranksAfter } from "./rank";

describe("rankBetween", () => {
  it("makes a first rank and appends after it", () => {
    const first = rankBetween(null, null);
    const second = rankBetween(first, null);
    expect(second > first).toBe(true);
  });

  it("inserts between adjacent ranks", () => {
    const a = "a";
    const b = "b";
    const mid = rankBetween(a, b);
    expect(mid > a && mid < b).toBe(true);
  });

  it("inserts before the first rank", () => {
    const first = rankBetween(null, null);
    const before = rankBetween(null, first);
    expect(before < first).toBe(true);
  });

  it("keeps order across many repeated inserts at the same spot", () => {
    let lo = rankBetween(null, null);
    const hi = rankBetween(lo, null);
    for (let i = 0; i < 60; i++) {
      const mid = rankBetween(lo, hi);
      expect(mid > lo && mid < hi).toBe(true);
      lo = mid;
    }
  });

  it("rejects inverted and equal bounds", () => {
    expect(() => rankBetween("b", "a")).toThrow();
    expect(() => rankBetween("a", "a")).toThrow();
  });

  it("stays inside the range when the bounds share a prefix", () => {
    const inside = (a: string | null, b: string | null) => {
      const mid = rankBetween(a, b);
      if (a) expect(mid > a).toBe(true);
      if (b) expect(mid < b).toBe(true);
      return mid;
    };
    inside("a1", "a5");
    inside("a1", "a2");
    inside("a1z", "a2");
    inside("a1", "a1V");
    // Repeated inserts between two neighbours that share a long prefix.
    let lo = "ab1";
    const hi = "ab5";
    for (let i = 0; i < 40; i++) lo = inside(lo, hi);
  });
});

describe("ranksAfter and compareRank", () => {
  it("produces increasing ranks and sorts nulls last", () => {
    const ranks = ranksAfter(null, 5);
    expect([...ranks].sort()).toEqual(ranks);
    expect([null, ranks[1], ranks[0]].sort(compareRank)).toEqual([
      ranks[0],
      ranks[1],
      null,
    ]);
  });
});

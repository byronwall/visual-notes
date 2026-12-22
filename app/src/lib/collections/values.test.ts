import { describe, expect, it } from "vitest";
import type { CollectionProperty } from "./types";
import {
  coerceValue,
  formatValueText,
  isEmptyValue,
  isDateString,
  numberDraft,
  parseLooseDate,
  parseLooseText,
  parseNumberDraft,
  validateValue,
} from "./values";

const prop = (
  kind: CollectionProperty["kind"],
  config: CollectionProperty["config"] = {},
): CollectionProperty => ({
  id: `p_${kind}`,
  name: kind,
  kind,
  config,
  position: 0,
});

const options = [
  {
    id: "o1",
    name: "Reading",
    color: "blue" as const,
    group: "doing" as const,
  },
  { id: "o2", name: "Done", color: "green" as const, group: "done" as const },
];

describe("validateValue", () => {
  it.each([
    ["text", "hello", "hello"],
    ["text", "", null],
    ["number", 3.5, 3.5],
    ["checkbox", true, true],
    ["checkbox", false, null],
  ] as const)("%s accepts %j", (kind, input, expected) => {
    expect(validateValue(prop(kind), input)).toEqual({
      ok: true,
      value: expected,
    });
  });

  it.each([
    ["text", 4],
    ["number", "4"],
    ["number", Number.NaN],
    ["checkbox", "yes"],
    ["date", "2026-10-19"],
    ["date", { start: "2026-13-01" }],
    ["date", { start: "2007-02-31" }],
    ["date", { start: "1909-02-29" }],
    ["date", { start: "2026-04-31T09:00" }],
    ["date", { start: "2026-10-19", end: "2026-10-01" }],
    ["created_time", { start: "2026-10-19" }],
  ] as const)("%s rejects %j", (kind, input) => {
    expect(validateValue(prop(kind), input).ok).toBe(false);
  });

  it("checks option ids for select-like kinds", () => {
    expect(validateValue(prop("select", { options }), "o1").ok).toBe(true);
    expect(validateValue(prop("status", { options }), "nope").ok).toBe(false);
    expect(
      validateValue(prop("multi_select", { options }), ["o1", "o1"]),
    ).toEqual({
      ok: true,
      value: ["o1"],
    });
    expect(
      validateValue(prop("multi_select", { options }), ["o1", "x"]).ok,
    ).toBe(false);
  });

  it("bounds ratings", () => {
    const rating = prop("number", { format: "rating", ratingMax: 5 });
    expect(validateValue(rating, 5).ok).toBe(true);
    expect(validateValue(rating, 6).ok).toBe(false);
    expect(validateValue(rating, 2.5).ok).toBe(false);
  });

  it("accepts dates with time and ranges", () => {
    expect(
      validateValue(prop("date"), {
        start: "2026-10-19T09:30",
        end: "2026-10-20",
      }),
    ).toEqual({
      ok: true,
      value: { start: "2026-10-19T09:30", end: "2026-10-20" },
    });
  });

  it("always allows clearing", () => {
    expect(validateValue(prop("select", { options }), null)).toEqual({
      ok: true,
      value: null,
    });
  });
});

describe("validateValue limits", () => {
  it("caps text at 10,000 characters", () => {
    expect(validateValue(prop("text"), "a".repeat(10_000)).ok).toBe(true);
    expect(validateValue(prop("text"), "a".repeat(10_001)).ok).toBe(false);
  });

  it("accepts a rating of 0 and rejects 6, 2.5 and -1", () => {
    const rating = prop("number", { format: "rating" });
    expect(validateValue(rating, 0)).toEqual({ ok: true, value: 0 });
    expect(validateValue(rating, 5).ok).toBe(true);
    for (const bad of [6, 2.5, -1])
      expect(validateValue(rating, bad).ok).toBe(false);
  });

  it("returns an error, not a throw, for a multi-select given a non-list", () => {
    const multi = prop("multi_select", { options });
    for (const bad of [3, "o1", { 0: "o1" }])
      expect(validateValue(multi, bad).ok).toBe(false);
  });
});

describe("dates that do not exist", () => {
  it("accepts real days, including leap days", () => {
    for (const ok of ["2024-02-29", "2000-02-29", "2026-12-31", "2026-04-30T23:59"])
      expect(isDateString(ok)).toBe(true);
  });

  it("rejects days a month does not have", () => {
    for (const bad of [
      "2007-02-31",
      "2026-02-30",
      "1909-02-29",
      "1900-02-29",
      "2026-04-31",
      "2007-02-31T23:21",
      "2026-00-10",
    ])
      expect(isDateString(bad)).toBe(false);
  });

  it("parseLooseDate returns null for them", () => {
    expect(parseLooseDate("2007-02-31T23:21")).toBeNull();
    expect(parseLooseDate("1909-02-29")).toBeNull();
    expect(parseLooseDate("2026-02-30 10:00")).toBeNull();
    expect(parseLooseDate("2024-02-29")).toBe("2024-02-29");
  });

  it("parseLooseDate never returns a malformed date for free text", () => {
    // A year below 1000 used to come back as "122-01-01T".
    for (const text of ["-sİ\n0122", "Jan 1 122", "122", "year 50"]) {
      const got = parseLooseDate(text);
      expect(got === null || isDateString(got)).toBe(true);
    }
  });
});

describe("formatValueText", () => {
  it("formats numbers by format", () => {
    expect(formatValueText(prop("number", { format: "percent" }), 0.25)).toBe(
      "25%",
    );
    expect(formatValueText(prop("number", { format: "currency" }), 12)).toBe(
      "$12.00",
    );
    expect(formatValueText(prop("number", { format: "rating" }), 4)).toBe(
      "4/5",
    );
  });

  it("formats options and dates", () => {
    expect(
      formatValueText(prop("multi_select", { options }), ["o1", "o2"]),
    ).toBe("Reading, Done");
    expect(
      formatValueText(prop("date"), { start: "2026-10-19", end: "2026-10-21" }),
    ).toBe("Oct 19, 2026 → Oct 21, 2026");
  });
});

describe("parseLooseText", () => {
  it("parses numbers, money, and percents", () => {
    expect(parseLooseText(prop("number"), "$1,200").value).toBe(1200);
    expect(parseLooseText(prop("number"), "40%").value).toBe(0.4);
    expect(parseLooseText(prop("number"), "abc").failed).toBe(true);
  });

  it("resolves option names and reports new ones", () => {
    expect(parseLooseText(prop("select", { options }), "reading")).toEqual({
      value: "o1",
      newOptions: [],
      failed: false,
    });
    expect(
      parseLooseText(prop("multi_select", { options }), "Done, Fresh"),
    ).toEqual({
      value: ["o2"],
      newOptions: ["Fresh"],
      failed: false,
    });
  });

  it("parses dates and checkboxes", () => {
    expect(
      parseLooseText(prop("date"), "2026-10-19 → 2026-10-22").value,
    ).toEqual({
      start: "2026-10-19",
      end: "2026-10-22",
    });
    expect(parseLooseText(prop("checkbox"), "yes").value).toBe(true);
    expect(parseLooseText(prop("checkbox"), "maybe").failed).toBe(true);
  });
});

describe("coerceValue", () => {
  it("keeps option ids between select and multi-select", () => {
    const select = prop("select", { options });
    const multi = prop("multi_select", { options });
    expect(coerceValue(select, multi, "o1")).toEqual({
      value: ["o1"],
      newOptions: [],
      lost: false,
    });
    expect(coerceValue(multi, select, ["o1", "o2"]).lost).toBe(true);
  });

  it("converts text to numbers and flags failures", () => {
    expect(coerceValue(prop("text"), prop("number"), "42").value).toBe(42);
    expect(coerceValue(prop("text"), prop("number"), "lots").lost).toBe(true);
  });

  it("converts numbers to text", () => {
    expect(coerceValue(prop("number"), prop("text"), 4).value).toBe("4");
  });
});

describe("isEmptyValue", () => {
  it("treats null, blanks, false, and empty lists as empty", () => {
    expect(
      [null, "", false, [], undefined].every((v) => isEmptyValue(v as never)),
    ).toBe(true);
    expect(isEmptyValue(0)).toBe(false);
  });
});

describe("parseNumberDraft", () => {
  const plain = prop("number");
  const pct = prop("number", { format: "percent" });
  it("reads numbers with currency and thousands marks", () => {
    expect(parseNumberDraft(plain, " $1,250.5 ")).toEqual({ value: 1250.5 });
  });
  it("clears on empty text", () => {
    expect(parseNumberDraft(plain, "  ")).toEqual({ value: null });
  });
  it("rejects text that is not a number", () => {
    expect(parseNumberDraft(plain, "abc")).toEqual({ error: "Enter a number" });
    expect(parseNumberDraft(pct, "12x")).toEqual({ error: "Enter a percent" });
  });
  it("takes whole percents with or without the sign", () => {
    expect(parseNumberDraft(pct, "45")).toEqual({ value: 0.45 });
    expect(parseNumberDraft(pct, "45%")).toEqual({ value: 0.45 });
    expect(numberDraft(pct.config, 0.45)).toBe("45");
  });
});

it("reads a year or a year-month as that day in any time zone", () => {
  expect(parseLooseDate("2026")).toBe("2026-01-01");
  expect(parseLooseDate("2026-10")).toBe("2026-10-01");
  expect(parseLooseDate("2026-13")).toBeNull();
});

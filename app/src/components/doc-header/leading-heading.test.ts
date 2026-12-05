import { describe, expect, it } from "vitest";
import { titlesMatch } from "./leading-heading";
import { formatRelativeShort } from "./relative-time";

describe("titlesMatch", () => {
  it("compares titles ignoring extra whitespace", () => {
    expect(titlesMatch(" A  title", "A title ")).toBe(true);
    expect(titlesMatch("A title", "Another")).toBe(false);
    expect(titlesMatch(undefined, "A")).toBe(false);
  });
});

describe("formatRelativeShort", () => {
  const now = Date.parse("2026-10-16T12:00:00Z");
  it("labels recent saves compactly", () => {
    expect(formatRelativeShort(now, "2026-10-16T11:59:50Z")).toBe("just now");
    expect(formatRelativeShort(now, "2026-10-16T11:55:00Z")).toBe("5m ago");
    expect(formatRelativeShort(now, "2026-10-16T09:00:00Z")).toBe("3h ago");
    expect(formatRelativeShort(now, "2026-10-13T12:00:00Z")).toBe("3d ago");
  });
});

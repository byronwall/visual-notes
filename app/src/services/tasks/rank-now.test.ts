import { describe, expect, it } from "vitest";
import {
  isNow,
  rankNow,
  sortNow,
  todayKeyAt,
  type RankableTask,
} from "./rank-now";

// The expected order is written from the plan's rule, not read back from the
// function: urgent; overdue; due today; high; due in the next 7 days; then
// the rest by due date and then age (older first). Closed tasks are not
// ranked.

const today = "2026-12-14";
type Row = RankableTask & { name: string };
const task = (name: string, fields: Partial<RankableTask> = {}): Row => ({
  name,
  id: name,
  status: "waiting",
  importance: "normal",
  dueDate: null,
  createdAt: "2026-12-01T12:00:00.000Z",
  ...fields,
});

const rows: Row[] = [
  task("rest, no date, newer", { createdAt: "2026-12-10T00:00:00.000Z" }),
  task("rest, due in 8 days", { dueDate: "2026-12-22" }),
  task("done, urgent", { status: "complete", importance: "urgent" }),
  task("due in 7 days", { dueDate: "2026-12-21" }),
  task("high, no date", { importance: "high" }),
  task("due today", { dueDate: "2026-12-14" }),
  task("overdue a week", { dueDate: "2026-12-07" }),
  task("urgent, due later", { importance: "urgent", dueDate: "2027-01-05" }),
  task("rest, no date, older", { createdAt: "2026-11-01T00:00:00.000Z" }),
  task("high, due in 3 days", { importance: "high", dueDate: "2026-12-17" }),
  task("overdue a day", { dueDate: "2026-12-13", status: "started" }),
  task("urgent, no date", { importance: "urgent" }),
  task("cancelled, overdue", { status: "cancelled", dueDate: "2026-12-01" }),
  task("high, overdue", { importance: "high", dueDate: "2026-12-10" }),
  task("deferred, due tomorrow", { status: "deferred", dueDate: "2026-12-15" }),
];

describe("sortNow", () => {
  it("orders open tasks by the Now tiers and puts closed tasks last", () => {
    expect(sortNow(rows, today).map((row) => row.name)).toEqual([
      // urgent: dated before undated
      "urgent, due later",
      "urgent, no date",
      // overdue (importance high does not lift it out of overdue)
      "overdue a week",
      "high, overdue",
      "overdue a day",
      // due today
      "due today",
      // high
      "high, due in 3 days",
      "high, no date",
      // due in the next 7 days
      "deferred, due tomorrow",
      "due in 7 days",
      // the rest: due date, then older first
      "rest, due in 8 days",
      "rest, no date, older",
      "rest, no date, newer",
      // closed, in their incoming order
      "done, urgent",
      "cancelled, overdue",
    ]);
  });

  it("splits Now (urgent, overdue, due today, high) from Later", () => {
    const now = rows.filter((row) => isNow(row, today)).map((row) => row.name);
    expect(now.sort()).toEqual(
      [
        "urgent, due later",
        "urgent, no date",
        "overdue a week",
        "high, overdue",
        "overdue a day",
        "due today",
        "high, due in 3 days",
        "high, no date",
      ].sort(),
    );
  });

  it("does not rank closed tasks and reads Date due dates", () => {
    expect(rankNow(task("x", { status: "complete" }), today)).toBeNull();
    const dated = task("x", { dueDate: new Date("2026-12-14T00:00:00.000Z") });
    expect(isNow(dated, today)).toBe(true);
  });

  it("breaks a full tie by id, whatever order the caller passes in", () => {
    const a = task("a", { id: "cm-a", dueDate: "2026-12-20" });
    const b = task("b", { id: "cm-b", dueDate: "2026-12-20" });
    expect(sortNow([b, a], today).map((row) => row.id)).toEqual([
      "cm-a",
      "cm-b",
    ]);
    expect(sortNow([a, b], today).map((row) => row.id)).toEqual([
      "cm-a",
      "cm-b",
    ]);
  });
});

describe("todayKeyAt", () => {
  it("uses the app's zone, not UTC, in the evening", () => {
    // 21:00 on Dec 14 in Indianapolis is already Dec 15 in UTC.
    expect(todayKeyAt(new Date("2026-12-15T02:00:00.000Z"))).toBe("2026-12-14");
    expect(todayKeyAt(new Date("2026-12-15T06:00:00.000Z"))).toBe("2026-12-15");
  });
});

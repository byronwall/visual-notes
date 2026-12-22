import { describe, expect, it } from "vitest";
import {
  formatDue,
  formatDuration,
  matchesDueFilter,
  summarizeTasks,
  taskLinks,
} from "./taskFormat";
import { formatTaskTitle, parseTaskInput, parseTaskTitle } from "./taskTitle";
import type { TaskItem } from "~/services/tasks/tasks.service";

// 2026-10-16 is a Friday.
const TODAY = "2026-10-16";

describe("matchesDueFilter", () => {
  const due = (dueDate: string | null, status = "waiting") =>
    ({ dueDate, status }) as TaskItem;

  it("keeps open tasks on the matching side of today", () => {
    expect(matchesDueFilter(due("2026-10-15"), "overdue", TODAY)).toBe(true);
    expect(matchesDueFilter(due(TODAY), "overdue", TODAY)).toBe(false);
    expect(matchesDueFilter(due(TODAY), "today", TODAY)).toBe(true);
    expect(matchesDueFilter(due(null), "today", TODAY)).toBe(false);
    expect(matchesDueFilter(due(TODAY, "complete"), "today", TODAY)).toBe(false);
  });
});

describe("parseTaskInput", () => {
  it("pulls tags, due, and duration tokens out of the title", () => {
    expect(parseTaskInput("Buy firewood #camp @tomorrow ~30m", TODAY)).toEqual({
      title: "Buy firewood",
      tags: ["camp"],
      dueDate: "2026-10-17",
      durationMinutes: 30,
    });
  });

  it("keeps extra lines and reads tokens from any line", () => {
    expect(
      parseTaskInput("Fix gate #home\n\n  ask about hinges  @tomorrow\n", TODAY),
    ).toEqual({
      title: "Fix gate\nask about hinges",
      tags: ["home"],
      dueDate: "2026-10-17",
      durationMinutes: undefined,
    });
  });

  it("resolves weekdays to the next occurrence, never today", () => {
    expect(parseTaskInput("Call @mon", TODAY).dueDate).toBe("2026-10-19");
    expect(parseTaskInput("Call @fri", TODAY).dueDate).toBe("2026-10-23");
    expect(parseTaskInput("Call @next-week", TODAY).dueDate).toBe("2026-10-19");
    expect(parseTaskInput("Call @2026-12-01", TODAY).dueDate).toBe("2026-12-01");
  });

  it("parses hour and mixed durations", () => {
    expect(parseTaskInput("Deep work ~1h30m", TODAY).durationMinutes).toBe(90);
    expect(parseTaskInput("Deep work ~1.5h", TODAY).durationMinutes).toBe(90);
    expect(parseTaskInput("Deep work ~45", TODAY).durationMinutes).toBe(45);
  });

  it("leaves unknown @words and inline emails alone", () => {
    const parsed = parseTaskInput("Email byron@example.com @someone", TODAY);
    expect(parsed.title).toBe("Email byron@example.com @someone");
    expect(parsed.dueDate).toBeUndefined();
    expect(parsed.durationMinutes).toBeUndefined();
  });

  it("matches the legacy title parser when no tokens are present", () => {
    expect(parseTaskInput("Fix porch #home #home", TODAY)).toEqual({
      ...parseTaskTitle("Fix porch #home #home"),
      dueDate: undefined,
      durationMinutes: undefined,
    });
  });
});

describe("formatTaskTitle", () => {
  // Opening a task's inline edit shows formatTaskTitle; Enter saves
  // parseTaskInput of it. That must not change a task.
  it.each([
    "Fix issue #12",
    "Call @mon about it",
    "Block ~30m of time",
    "Mix #12 @tomorrow ~1h30m in one line",
    "Typed \\#12 stays as typed",
    "Two lines\n#7 on the second",
    "@tomorrow first",
    "Mail byron@example.com and C# code",
  ])("round-trips the title %j", (title) => {
    for (const tags of [[], ["home", "camp"]]) {
      expect(parseTaskInput(formatTaskTitle(title, tags), TODAY)).toEqual({
        title,
        tags,
        dueDate: undefined,
        durationMinutes: undefined,
      });
    }
  });

  it("still reads a typed token after the escape is removed", () => {
    expect(parseTaskInput("Fix issue #12", TODAY).tags).toEqual(["12"]);
    expect(parseTaskInput("Fix issue \\#12", TODAY)).toMatchObject({
      title: "Fix issue #12",
      tags: [],
    });
  });
});

describe("taskLinks", () => {
  it("shows URL values only, and never a script link", () => {
    const links = taskLinks({
      gmail_url: "https://mail.example.com/#all/1",
      event_note: "message:%3Cabc%40example.com%3E",
      subject: "Coffee on Monday",
      bad_url: "javascript:alert(1)",
    });
    expect(links.map((link) => link.label)).toEqual(["gmail", "event note"]);
  });
});

describe("formatDue", () => {
  it("labels nearby dates relatively", () => {
    expect(formatDue(TODAY, TODAY).label).toBe("Today");
    expect(formatDue("2026-10-17", TODAY).label).toBe("Tomorrow");
    expect(formatDue("2026-10-15", TODAY)).toMatchObject({
      label: "Yesterday",
      tone: "overdue",
    });
    expect(formatDue("2026-10-12", TODAY).label).toBe("4d overdue");
    expect(formatDue("2026-10-20", TODAY)).toMatchObject({ label: "Tue", tone: "soon" });
    expect(formatDue("2026-11-02", TODAY)).toMatchObject({ label: "Nov 2", tone: "later" });
  });

  it("names the year of a far date", () => {
    expect(formatDue("2031-03-14", TODAY).label).toBe("Mar 14, 2031");
    expect(formatDue("2027-01-05", TODAY).label).toBe("Jan 5");
    expect(formatDue("2025-03-03", TODAY, true).label).toBe("Mar 3, 2025");
  });

  it("does not flag finished work as overdue", () => {
    expect(formatDue("2026-10-12", TODAY, true)).toMatchObject({
      label: "Oct 12",
      tone: "done",
    });
  });
});

describe("formatDuration", () => {
  it("formats minutes and hours", () => {
    expect(formatDuration(15)).toBe("15m");
    expect(formatDuration(60)).toBe("1h");
    expect(formatDuration(135)).toBe("2h 15m");
  });
});

describe("summarizeTasks", () => {
  const task = (overrides: Partial<TaskItem>): TaskItem => ({
    id: "t",
    listId: "l",
  createdVia: "ui",
    title: "x",
    notes: null,
    importance: "normal",
    status: "waiting",
    dueDate: null,
    durationMinutes: null,
    tags: [],
    meta: null,
    parentTaskId: null,
    sortOrder: 0,
    createdAt: "",
    updatedAt: "",
    ...overrides,
  });

  it("counts open, done, overdue, and planned minutes", () => {
    expect(
      summarizeTasks(
        [
          task({ dueDate: "2026-10-10", durationMinutes: 30 }),
          task({ dueDate: TODAY, status: "started", durationMinutes: 15 }),
          task({ status: "complete", durationMinutes: 60, dueDate: "2026-10-01" }),
          task({ status: "cancelled" }),
        ],
        TODAY
      )
    ).toEqual({ open: 2, done: 2, overdue: 1, dueToday: 1, plannedMinutes: 45 });
  });
});

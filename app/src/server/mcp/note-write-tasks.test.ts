import { describe, expect, it, vi } from "vitest";
import type { NoteDoc } from "~/lib/note-content/types";

const ctx = { origin: "https://notes.test", actorId: "test", scopes: [], scopeChallenge: "" };
const findMany = vi.fn();
vi.mock("~/server/db", () => ({ prisma: { taskItem: { findMany } } }));

const { reportNoteTasks } = await import("./note-write-tasks");

const taskLine = (taskId: string) => ({ type: "taskRef", attrs: { taskId } });
const doc = (...ids: string[]): NoteDoc => ({ type: "doc", content: ids.map(taskLine) });

describe("reportNoteTasks", () => {
  it("says nothing for a note without task lines", async () => {
    expect(await reportNoteTasks(ctx, null, doc())).toEqual({});
  });

  it("lists task lines with their stored day and marks new ones", async () => {
    findMany.mockResolvedValue([
      { id: "a", title: "Replace motor", status: "waiting", dueDate: new Date("2026-10-22T00:00:00Z") },
      { id: "b", title: "Buy part", status: "complete", dueDate: null },
    ]);
    const report = await reportNoteTasks(ctx, doc("a"), doc("a", "b"));
    expect(report.tasks).toEqual([
      { id: "a", title: "Replace motor", status: "waiting", appUrl: "https://notes.test/tasks/a", dueDate: "2026-10-22", created: false },
      { id: "b", title: "Buy part", status: "complete", appUrl: "https://notes.test/tasks/b", dueDate: null, created: true },
    ]);
    expect(report.notice).toBeUndefined();
  });

  it("warns when one write files a procedure as many Inbox tasks", async () => {
    const ids = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9"];
    findMany.mockResolvedValue(ids.map((id) => ({ id, title: id, status: "waiting", dueDate: null })));
    const report = await reportNoteTasks(ctx, null, doc(...ids));
    expect(report.tasks).toHaveLength(9);
    expect(report.notice).toMatch(/added 9 tasks.*numbered list/);
  });

  it("tells the writer that new checkboxes are not tasks and how to make one", async () => {
    const box = (id: string) => ({ type: "checkItem", attrs: { id, checked: false } });
    const before: NoteDoc = { type: "doc", content: [box("old1")] };
    const after: NoteDoc = { type: "doc", content: [box("old1"), box("new1"), box("new2")] };
    const report = await reportNoteTasks(ctx, before, after);
    expect(report.tasks).toBeUndefined();
    expect(report.notice).toMatch(/2 new checkbox lines.*not a task.*tasks_create with noteId/);
    expect(await reportNoteTasks(ctx, after, after)).toEqual({});
  });
});

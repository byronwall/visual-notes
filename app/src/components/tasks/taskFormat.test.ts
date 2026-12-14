import { describe, expect, it } from "vitest";
import { changedTaskFields } from "./taskFormat";

describe("changedTaskFields", () => {
  const opened = {
    title: "Pay the invoice",
    notes: null,
    importance: "normal" as const,
    status: "waiting" as const,
    dueDate: null,
    durationMinutes: null,
    tags: ["money"],
    meta: { source: "mail" },
  };

  it("returns only what the form changed, so other writers' edits stay", () => {
    expect(
      changedTaskFields(opened, {
        ...opened,
        notes: "",
        tags: ["money"],
        meta: { source: "mail" },
        dueDate: "2026-12-20",
      }),
    ).toEqual({ dueDate: "2026-12-20" });
  });

  it("returns notes and importance when the form changed them", () => {
    expect(
      changedTaskFields(opened, {
        ...opened,
        notes: "Call first",
        importance: "urgent",
      }),
    ).toEqual({ notes: "Call first", importance: "urgent" });
  });
});

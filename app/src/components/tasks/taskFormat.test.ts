import { describe, expect, it } from "vitest";
import { changedTaskFields, messageLink, taskLinks } from "./taskFormat";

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

describe("messageLink", () => {
  it("encodes the brackets and @ of a Message-ID", () => {
    expect(messageLink("<CAB123@mail.gmail.com>")).toBe(
      "message://%3CCAB123%40mail.gmail.com%3E",
    );
    expect(messageLink("abc@example.com")).toBe(
      "message://%3Cabc%40example.com%3E",
    );
  });

  it("drops text outside the angle brackets and refuses an empty id", () => {
    expect(messageLink("Message-ID: <x@y.z> (copied)")).toBe(
      "message://%3Cx%40y.z%3E",
    );
    expect(messageLink("  ")).toBeNull();
    expect(messageLink("<>")).toBeNull();
    expect(messageLink(undefined)).toBeNull();
  });
});

describe("taskLinks", () => {
  it("puts a mail chip before the Gmail link when meta has message_id", () => {
    const links = taskLinks({
      message_id: "<a@b.c>",
      gmail_url: "https://mail.google.com/mail/u/0/#inbox/abc",
    });
    expect(links.map((l) => [l.label, l.href])).toEqual([
      ["mail", "message://%3Ca%40b.c%3E"],
      ["gmail", "https://mail.google.com/mail/u/0/#inbox/abc"],
    ]);
  });
});

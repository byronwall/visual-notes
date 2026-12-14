import { PrismaClient } from "@prisma/client";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  testDatabaseEnabled as enabled,
  testDatabaseUrl as url,
} from "~/test/database";

// The task tools end to end: SDK client ↔ real server ↔ real task store and
// database, so the rules (Inbox default, note-owned text, subtree moves) are
// checked where they live.

const { client: db } = vi.hoisted(() => ({
  client: { current: null as PrismaClient | null },
}));
vi.mock("~/server/db", () => ({
  get prisma() {
    return db.current;
  },
}));
vi.mock("~/server/events/action-events", () => ({ logActionEvent: vi.fn() }));
vi.mock("~/features/docs-index/data/docs.queries.search", () => ({
  searchDocs: vi.fn(),
}));
vi.mock("./semantic", () => ({
  scheduleEmbeddingRefresh: vi.fn(),
  semanticSearch: vi.fn(),
}));

const { createNotesMcpServer } = await import("./tools");
const { serverTodayKey } = await import("~/server/tasks/task-store");
const { createNote } = await import("./notes-write");
const { contentColumns, prepareContent } = await import(
  "~/server/notes/note-store"
);

const ctx = {
  origin: "https://notes.test",
  actorId: "chatgpt:test",
  scopes: ["notes:read", "notes:write"],
  scopeChallenge: "",
};

type Json = Record<string, any>;

describe.skipIf(!enabled)("task tools (database)", () => {
  db.current = enabled
    ? new PrismaClient({ datasources: { db: { url } } })
    : null;
  const prisma = () => db.current!;
  const listIds: string[] = [];
  const docIds: string[] = [];
  const suffix = `${Date.now()}`;

  const connect = async () => {
    const server = createNotesMcpServer(ctx);
    const client = new Client({ name: "tasks-test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    return client;
  };
  const call = async (client: Client, name: string, args: Json) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0].text;
    const parsed = result.isError ? null : JSON.parse(text);
    return { error: Boolean(result.isError), text, json: parsed };
  };

  afterAll(async () => {
    if (!db.current) return;
    await prisma().taskItem.deleteMany({
      where: {
        OR: [{ listId: { in: listIds } }, { sourceDocId: { in: docIds } }],
      },
    });
    await prisma().taskList.deleteMany({ where: { id: { in: listIds } } });
    await prisma().doc.deleteMany({ where: { id: { in: docIds } } });
    await prisma().$disconnect();
  });

  it("creates lists and tasks, queries them, and moves a subtree across lists", async () => {
    const client = await connect();
    const work = await call(client, "tasks_create_list", {
      name: `Work ${suffix}`,
    });
    const later = await call(client, "tasks_create_list", {
      name: `Later ${suffix}`,
    });
    listIds.push(work.json.id, later.json.id);

    const parent = await call(client, "tasks_create", {
      list: `work ${suffix}`,
      title: "Ship the parity stack",
      dueDate: "2026-10-30",
      tags: ["mcp"],
    });
    expect(parent.json).toMatchObject({
      list: `Work ${suffix}`,
      dueDate: "2026-10-30",
    });
    const child = await call(client, "tasks_create", {
      list: work.json.id,
      parentTaskId: parent.json.id,
      title: "Write the docs",
    });

    const due = await call(client, "tasks_query", {
      list: work.json.id,
      dueBefore: "2026-10-31",
    });
    expect(due.json.tasks.map((t: Json) => t.title)).toEqual([
      "Ship the parity stack",
    ]);
    const tagged = await call(client, "tasks_query", {
      tag: "#mcp",
      list: work.json.id,
    });
    expect(tagged.json.tasks).toHaveLength(1);

    const moved = await call(client, "tasks_move", {
      id: parent.json.id,
      list: later.json.id,
    });
    expect(moved.json).toMatchObject({
      listId: later.json.id,
      parentTaskId: null,
    });
    const childRow = await prisma().taskItem.findUniqueOrThrow({
      where: { id: child.json.id },
    });
    expect(childRow).toMatchObject({
      listId: later.json.id,
      parentTaskId: parent.json.id,
    });

    const lists = await call(client, "tasks_list_lists", {});
    expect(
      lists.json.lists.find((l: Json) => l.id === later.json.id),
    ).toMatchObject({ openCount: 2, totalCount: 2 });
  });

  it("updates status and text on a task line in a user note", async () => {
    const client = await connect();
    const userDoc = await prisma().doc.create({
      data: {
        title: `User note ${suffix}`,
        ...contentColumns(prepareContent({ markdown: "" })),
      },
      select: { id: true },
    });
    docIds.push(userDoc.id);
    const list = await prisma().taskList.create({
      data: { name: `Inline ${suffix}` },
      select: { id: true },
    });
    listIds.push(list.id);
    const userTask = await prisma().taskItem.create({
      data: {
        listId: list.id,
        title: "Call the vet",
        sourceDocId: userDoc.id,
      },
      select: { id: true },
    });

    const done = await call(client, "tasks_update", {
      updates: [
        { id: userTask.id, status: "complete", title: "Call the dentist" },
      ],
    });
    expect(done.json.tasks[0]).toMatchObject({
      status: "complete",
      title: "Call the dentist",
      note: { id: userDoc.id },
    });
  });

  it("finds the tasks a connector note created", async () => {
    const client = await connect();
    const note = await createNote(ctx, {
      title: `Agent note ${suffix}`,
      markdown: "- [ ] Agent line task",
    });
    docIds.push(note.id);
    const found = await call(client, "tasks_query", { noteId: note.id });
    expect(found.json.tasks).toEqual([
      expect.objectContaining({
        title: "Agent line task",
        list: "Inbox",
      }),
    ]);
    const renamed = await call(client, "tasks_update", {
      updates: [
        { id: found.json.tasks[0].id, title: "Agent line task, edited" },
      ],
    });
    expect(renamed.error).toBe(false);
  });

  it("returns the Now order for sort now, before the limit", async () => {
    const client = await connect();
    const list = await call(client, "tasks_create_list", {
      name: `Now ${suffix}`,
    });
    listIds.push(list.json.id);
    const day = (offset: number) => {
      const date = new Date(`${serverTodayKey()}T00:00:00.000Z`);
      date.setUTCDate(date.getUTCDate() + offset);
      return date.toISOString().slice(0, 10);
    };
    // Created in this order, so the created order is the age order.
    const make = (title: string, fields: Json = {}) =>
      call(client, "tasks_create", { list: list.json.id, title, ...fields });
    await make("Later, no date");
    await make("Due in 10 days", { dueDate: day(10) });
    await make("Due in 3 days", { dueDate: day(3) });
    await make("High", { importance: "high" });
    await make("Due today", { dueDate: day(0) });
    await make("Overdue", { dueDate: day(-1) });
    await make("Urgent", { importance: "urgent" });

    const sorted = await call(client, "tasks_query", {
      list: list.json.id,
      sort: "now",
    });
    // Written from the rule: urgent; overdue; due today; high; due in the
    // next 7 days; the rest by due date, then age.
    expect(sorted.json.tasks.map((t: Json) => t.title)).toEqual([
      "Urgent",
      "Overdue",
      "Due today",
      "High",
      "Due in 3 days",
      "Due in 10 days",
      "Later, no date",
    ]);
    const top = await call(client, "tasks_query", {
      list: list.json.id,
      sort: "now",
      limit: 2,
    });
    expect(top.json.tasks.map((t: Json) => t.title)).toEqual([
      "Urgent",
      "Overdue",
    ]);
  });

  it("refuses a title over 100 characters with a title-and-notes example", async () => {
    const client = await connect();
    const list = await call(client, "tasks_create_list", {
      name: `Titles ${suffix}`,
    });
    listIds.push(list.json.id);
    const long = "Check with Anne before paying the Epworth invoice ".repeat(3);
    const refused = await call(client, "tasks_create", {
      list: list.json.id,
      title: long,
    });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain("the limit is 100");
    expect(refused.text).toContain('"notes"');
    expect(
      await prisma().taskItem.count({ where: { listId: list.json.id } }),
    ).toBe(0);

    const made = await call(client, "tasks_create", {
      list: list.json.id,
      title: "Check with Anne before paying the Epworth invoice",
      notes: long,
    });
    expect(made.json).toMatchObject({
      notes: long.trim(),
      importance: "normal",
    });
    const renamed = await call(client, "tasks_update", {
      updates: [{ id: made.json.id, title: long }],
    });
    expect(renamed.error).toBe(true);
    expect(renamed.text).toContain("the limit is 100");
  });

  // Runs last: it fills the app-wide caps.
  it.each([
    ["urgent", 3],
    ["high", 10],
  ] as const)(
    "refuses a %s task over the cap of %i and names the open ones",
    async (level, cap) => {
      const client = await connect();
      const list = await call(client, "tasks_create_list", {
        name: `Caps ${level} ${suffix}`,
      });
      listIds.push(list.json.id);
      const open = await prisma().taskItem.count({
        where: {
          importance: level,
          status: { in: ["waiting", "started", "deferred"] },
        },
      });
      const filled: string[] = [];
      for (let i = open; i < cap; i += 1) {
        const made = await call(client, "tasks_create", {
          list: list.json.id,
          title: `${level} ${i} ${suffix}`,
          importance: level,
        });
        expect(made.error).toBe(false);
        filled.push(made.json.id);
      }

      const over = await call(client, "tasks_create", {
        list: list.json.id,
        title: `One ${level} too many ${suffix}`,
        importance: level,
      });
      expect(over.error).toBe(true);
      expect(over.text).toContain(`at most ${cap} open ${level} tasks`);
      if (filled.length) expect(over.text).toContain(filled[0]);

      // A task already at the level is not counted twice.
      if (filled.length) {
        const again = await call(client, "tasks_update", {
          updates: [{ id: filled[0], importance: level, title: "Still here" }],
        });
        expect(again.error).toBe(false);
      }

      // A closed task does not hold a slot.
      if (filled.length) {
        await call(client, "tasks_update", {
          updates: [{ id: filled[0], status: "cancelled" }],
        });
        const room = await call(client, "tasks_create", {
          list: list.json.id,
          title: `Room for one more ${level} ${suffix}`,
          importance: level,
        });
        expect(room.error).toBe(false);
      }
    },
  );
});

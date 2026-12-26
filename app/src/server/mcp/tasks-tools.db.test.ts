import { PrismaClient } from "@prisma/client";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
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
const { importanceCapGuard } = await import("./tasks-tools");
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
  const taskIds: string[] = [];
  const labelNames: string[] = [];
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
    // Agent tasks land in Inbox, so the test removes them by id.
    if (name === "tasks_create" && parsed?.id) taskIds.push(parsed.id);
    return { error: Boolean(result.isError), text, json: parsed };
  };
  const ours = () => ({
    OR: [{ id: { in: taskIds } }, { listId: { in: listIds } }],
  });
  const makeLabel = async (name: string, meaning = "") => {
    const full = `${name}-${suffix}`;
    await prisma().taskLabel.create({ data: { name: full, meaning } });
    labelNames.push(full);
    return full;
  };

  // The caps count across the app, so each test frees the slots it took.
  afterEach(async () => {
    if (!db.current) return;
    await prisma().taskItem.updateMany({
      where: { ...ours(), importance: { not: "normal" } },
      data: { status: "cancelled" },
    });
  });

  afterAll(async () => {
    if (!db.current) return;
    await prisma().taskItem.deleteMany({
      where: { OR: [...ours().OR, { sourceDocId: { in: docIds } }] },
    });
    await prisma().taskList.deleteMany({ where: { id: { in: listIds } } });
    await prisma().taskLabel.deleteMany({
      where: { name: { in: labelNames } },
    });
    await prisma().doc.deleteMany({ where: { id: { in: docIds } } });
    await prisma().$disconnect();
  });

  it("creates labelled tasks, queries them, and re-parents a subtree", async () => {
    const client = await connect();
    const label = await makeLabel("mcp", "Work on the connector");
    const listed = await call(client, "tasks_list_labels", {});
    expect(
      listed.json.labels.find((l: Json) => l.name === label),
    ).toMatchObject({ meaning: "Work on the connector", openCount: 0 });

    const parent = await call(client, "tasks_create", {
      title: `Ship the parity stack ${suffix}`,
      dueDate: "2026-10-30",
      // Case and spaces fold to the kebab-case name.
      labels: [label.toUpperCase().replace(/-/g, " ")],
    });
    const appUrl = `https://notes.test/tasks/${parent.json.id}`;
    expect(parent.json).toMatchObject({
      appUrl,
      dueDate: "2026-10-30",
      labels: [label],
      source: "agent",
    });
    expect(parent.json).not.toHaveProperty("list");
    const child = await call(client, "tasks_create", {
      parentTaskId: parent.json.id,
      title: "Write the docs",
    });

    const tagged = await call(client, "tasks_query", { label: `#${label}` });
    expect(tagged.json.tasks.map((t: Json) => t.id)).toEqual([parent.json.id]);

    expect(tagged.json.tasks[0].appUrl).toBe(appUrl);

    // A parent in another (internal) list takes the subtree with it.
    const list = await prisma().taskList.create({
      data: { name: `Elsewhere ${suffix}` },
      select: { id: true },
    });
    listIds.push(list.id);
    const host = await prisma().taskItem.create({
      data: { listId: list.id, title: "Host" },
      select: { id: true },
    });
    const moved = await call(client, "tasks_move", {
      id: parent.json.id,
      parentTaskId: host.id,
    });
    expect(moved.json).toMatchObject({ parentTaskId: host.id, appUrl });
    const rows = await prisma().taskItem.findMany({
      where: { id: { in: [parent.json.id, child.json.id] } },
      select: { listId: true },
    });
    expect(rows.map((r) => r.listId)).toEqual([list.id, list.id]);

    const after = await call(client, "tasks_list_labels", {});
    expect(
      after.json.labels.find((l: Json) => l.name === label),
    ).toMatchObject({ openCount: 1 });
  });

  it("refuses a label that is not on the list, names every label, and writes nothing", async () => {
    const client = await connect();
    const known = await makeLabel("errands", "Out-of-house trips");
    const unknown = `made-up-${suffix}`;
    const title = `Buy stamps ${suffix}`;

    const refused = await call(client, "tasks_create", {
      title,
      labels: [known, unknown],
    });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain(`"${unknown}"`);
    expect(refused.text).toContain(`${known} (Out-of-house trips)`);
    expect(refused.text).toContain("feedback_submit");
    expect(await prisma().taskItem.count({ where: { title } })).toBe(0);
    expect(
      await prisma().taskLabel.count({ where: { name: unknown } }),
    ).toBe(0);

    const made = await call(client, "tasks_create", { title, labels: [known] });
    expect(made.json.labels).toEqual([known]);
    const update = await call(client, "tasks_update", {
      updates: [
        { id: made.json.id, status: "started", labels: [known, unknown] },
      ],
    });
    expect(update.error).toBe(true);
    expect(update.text).toContain(`"${unknown}"`);
    const row = await prisma().taskItem.findUniqueOrThrow({
      where: { id: made.json.id },
    });
    expect(row).toMatchObject({ status: "waiting", tags: [known] });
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

  it("stores a closing note with closedAt, logs it, and clears both on reopen", async () => {
    const { logActionEvent } = await import("~/server/events/action-events");
    const client = await connect();
    const made = await call(client, "tasks_create", {
      title: `Renew the permit ${suffix}`,
    });
    const id = made.json.id;
    const closed = await call(client, "tasks_update", {
      updates: [{ id, status: "cancelled", closingNote: "Not needed after the move" }],
    });
    expect(closed.json.tasks[0].closingNote).toBe("Not needed after the move");
    const row = await prisma().taskItem.findUnique({ where: { id } });
    expect(row?.closingNote).toBe("Not needed after the move");
    expect(row?.closedAt).toBeInstanceOf(Date);
    expect(logActionEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "task.updated",
        entityId: id,
        payload: expect.objectContaining({
          status: "cancelled",
          closingNote: "Not needed after the move",
        }),
      }),
    );

    await call(client, "tasks_update", { updates: [{ id, status: "waiting" }] });
    const reopened = await prisma().taskItem.findUnique({ where: { id } });
    expect(reopened).toMatchObject({ closingNote: null, closedAt: null });
  });

  it("finds the tasks a connector note created", async () => {
    const client = await connect();
    const note = await createNote(ctx, {
      title: `Agent note ${suffix}`,
      markdown: "{{task}} Agent line task",
    });
    docIds.push(note.id);
    const found = await call(client, "tasks_query", { noteId: note.id });
    expect(found.json.tasks).toEqual([
      expect.objectContaining({
        title: "Agent line task",
        source: "note",
      }),
    ]);
    const renamed = await call(client, "tasks_update", {
      updates: [
        { id: found.json.tasks[0].id, title: "Agent line task, edited" },
      ],
    });
    expect(renamed.error).toBe(false);
  });

  it("adds a task to the end of a note with noteId, through the note write path", async () => {
    const client = await connect();
    const note = await createNote(ctx, {
      title: `Note for tasks ${suffix}`,
      markdown: "Intro\n\n- [ ] Just a checkbox",
    });
    docIds.push(note.id);
    const made = await call(client, "tasks_create", {
      title: "Call Will about the roof",
      noteId: note.id,
    });
    expect(made.error).toBe(false);
    expect(made.json).toMatchObject({
      title: "Call Will about the roof",
      source: "note",
      appUrl: `https://notes.test/tasks/${made.json.id}`,
      note: { id: note.id, appUrl: `https://notes.test/docs/${note.id}` },
    });
    const doc = await prisma().doc.findUniqueOrThrow({
      where: { id: note.id },
      select: { content: true },
    });
    const blocks = (doc.content as Json).content as Json[];
    expect(blocks.map((b) => b.type)).toEqual(["paragraph", "checkItem", "taskRef"]);
    expect(blocks[2]).toMatchObject({
      attrs: { taskId: made.json.id, id: made.json.note.blockId },
      content: [{ type: "text", text: "Call Will about the roof" }],
    });
    const revisions = await prisma().docRevision.count({ where: { docId: note.id } });
    expect(revisions).toBe(1);

    const missing = await call(client, "tasks_create", {
      title: "Nowhere",
      noteId: "no_such_note",
    });
    expect(missing.error).toBe(true);
    expect(await prisma().taskItem.count({ where: { title: "Nowhere", listId: made.json.listId } })).toBe(0);
  });

  it("returns the Now order for sort now, before the limit", async () => {
    const client = await connect();
    const label = await makeLabel("now");
    const list = await prisma().taskList.create({
      data: { name: `Now ${suffix}` },
      select: { id: true },
    });
    listIds.push(list.id);
    const day = (offset: number) => {
      const date = new Date(`${serverTodayKey()}T00:00:00.000Z`);
      date.setUTCDate(date.getUTCDate() + offset);
      return date.toISOString().slice(0, 10);
    };
    // Created in this order, so the created order is the age order.
    const make = (title: string, fields: Json = {}) =>
      call(client, "tasks_create", { labels: [label], title, ...fields });
    await make("Later, no date");
    await make("Due in 10 days", { dueDate: day(10) });
    await make("Due in 3 days", { dueDate: day(3) });
    // Raised tasks go in directly: the app-wide caps may already be full.
    const raised = (title: string, importance: "high" | "urgent") =>
      prisma().taskItem.create({
        data: { listId: list.id, title, importance, tags: [label] },
      });
    await raised("High", "high");
    await make("Due today", { dueDate: day(0) });
    await make("Overdue", { dueDate: day(-1) });
    await raised("Urgent", "urgent");

    const sorted = await call(client, "tasks_query", { label, sort: "now" });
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
      label,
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
    const long = "Check with Anne before paying the Epworth invoice ".repeat(3);
    const refused = await call(client, "tasks_create", { title: long });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain("the limit is 100");
    expect(refused.text).toContain('"notes"');
    expect(
      await prisma().taskItem.count({ where: { title: long.trim() } }),
    ).toBe(0);

    const made = await call(client, "tasks_create", {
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

  it("accepts a title of exactly 100 characters and refuses 101", async () => {
    const client = await connect();
    const ok = await call(client, "tasks_create", {
      title: "x".repeat(100),
    });
    expect(ok.error).toBe(false);
    const over = await call(client, "tasks_create", {
      title: "x".repeat(101),
    });
    expect(over.text).toContain("title is 101 characters");
  });

  const openAt = (level: "urgent" | "high") =>
    prisma().taskItem.count({
      where: {
        importance: level,
        status: { in: ["waiting", "started", "deferred"] },
      },
    });

  /**
   * A list of this test's own with open tasks at `level` until the app holds
   * `count` of them. Returns their ids, or null when the database already
   * holds more than `count` (the test cannot set its starting point).
   */
  const fillTo = async (
    level: "urgent" | "high",
    count: number,
    name: string,
  ) => {
    const list = await prisma().taskList.create({
      data: { name: `${name} ${suffix}` },
      select: { id: true },
    });
    listIds.push(list.id);
    const open = await openAt(level);
    if (open > count) return null;
    const ids: string[] = [];
    for (let i = open; i < count; i += 1) {
      const row = await prisma().taskItem.create({
        data: {
          listId: list.id,
          title: `${name} ${level} ${i}`,
          importance: level,
        },
        select: { id: true },
      });
      ids.push(row.id);
    }
    return { listId: list.id, ids };
  };

  it.each([
    ["urgent", 3],
    ["high", 10],
  ] as const)(
    "refuses a %s task over the cap of %i and names the open ones",
    async (level, cap) => {
      const client = await connect();
      const filled = await fillTo(level, cap, `Caps ${level}`);
      if (!filled) return;
      const over = await call(client, "tasks_create", {
        title: `One ${level} too many ${suffix}`,
        importance: level,
      });
      expect(over.error).toBe(true);
      expect(over.text).toContain(`at most ${cap} open ${level} tasks`);
      if (filled.ids.length) expect(over.text).toContain(filled.ids[0]);

      // A closed task does not hold a slot.
      if (filled.ids.length) {
        await call(client, "tasks_update", {
          updates: [{ id: filled.ids[0], status: "cancelled" }],
        });
        const room = await call(client, "tasks_create", {
          title: `Room for one more ${level} ${suffix}`,
          importance: level,
        });
        expect(room.error).toBe(false);
      }
    },
  );

  it("makes a second writer wait for the cap check, so only one takes the last urgent slot", async (t) => {
    const client = await connect();
    const filled = await fillTo("urgent", 2, "Race");
    if (!filled) return t.skip();
    // Another agent's create holds its checked slot open for a moment.
    let checked!: () => void;
    const slotChecked = new Promise<void>((resolve) => (checked = resolve));
    const first = prisma().$transaction(async (tx) => {
      await importanceCapGuard([], { importance: "urgent" })(tx);
      checked();
      await new Promise((resolve) => setTimeout(resolve, 300));
      await tx.taskItem.create({
        data: {
          listId: filled.listId,
          title: `Race first ${suffix}`,
          importance: "urgent",
        },
      });
    });
    await slotChecked;
    const second = await call(client, "tasks_create", {
      title: `Race second ${suffix}`,
      importance: "urgent",
    });
    await first;
    expect(second.error).toBe(true);
    expect(await openAt("urgent")).toBe(3);
  });

  it("refuses reopening a closed urgent task when the cap is full", async (t) => {
    const client = await connect();
    const filled = await fillTo("urgent", 3, "Reopen");
    if (!filled) return t.skip();
    const closed = await prisma().taskItem.create({
      data: {
        listId: filled.listId,
        title: `Closed urgent ${suffix}`,
        importance: "urgent",
        status: "complete",
      },
      select: { id: true },
    });
    const reopen = await call(client, "tasks_update", {
      updates: [{ id: closed.id, status: "waiting" }],
    });
    expect(reopen.error).toBe(true);
    expect(reopen.text).toContain("at most 3 open urgent tasks");
    expect(await openAt("urgent")).toBe(3);
  });

  it("accepts a batch that lowers one urgent task and raises another at the cap", async (t) => {
    const client = await connect();
    const filled = await fillTo("urgent", 3, "Swap");
    if (!filled?.ids.length) return t.skip();
    const plain = await prisma().taskItem.create({
      data: { listId: filled.listId, title: `Plain ${suffix}` },
      select: { id: true },
    });
    const swap = await call(client, "tasks_update", {
      updates: [
        { id: filled.ids[0], importance: "normal" },
        { id: plain.id, importance: "urgent" },
      ],
    });
    expect(swap.error).toBe(false);
    expect(await openAt("urgent")).toBe(3);
  });

  it("does not refuse a write that raises nothing, even over the cap", async (t) => {
    const client = await connect();
    const filled = await fillTo("urgent", 3, "Over");
    if (!filled?.ids.length) return t.skip();
    // Byron can go over the cap in the page; an agent's edits still work.
    await prisma().taskItem.create({
      data: {
        listId: filled.listId,
        title: `Fourth ${suffix}`,
        importance: "urgent",
      },
    });
    const plain = await prisma().taskItem.create({
      data: { listId: filled.listId, title: `Plain ${suffix}` },
      select: { id: true },
    });
    const edit = await call(client, "tasks_update", {
      updates: [
        { id: filled.ids[0], title: "Renamed", importance: "urgent" },
        { id: plain.id, status: "started" },
      ],
    });
    expect(edit.error).toBe(false);
    const raise = await call(client, "tasks_update", {
      updates: [{ id: plain.id, importance: "urgent" }],
    });
    expect(raise.error).toBe(true);
    // A refused batch names a task it lowers too: it is open until the write.
    const lowered = await call(client, "tasks_update", {
      updates: [
        { id: filled.ids[0], importance: "normal" },
        { id: plain.id, importance: "urgent" },
      ],
    });
    expect(lowered.error).toBe(true);
    expect(lowered.text).toContain(filled.ids[0]);
  });
});

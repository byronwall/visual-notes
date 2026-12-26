import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it, vi } from "vitest";
import { testDatabaseEnabled as enabled, testDatabaseUrl as url } from "~/test/database";

const { client } = vi.hoisted(() => ({ client: { current: null as PrismaClient | null } }));
vi.mock("~/server/db", () => ({
  get prisma() {
    return client.current;
  },
}));
vi.mock("./semantic", () => ({ scheduleEmbeddingRefresh: vi.fn() }));
vi.mock("~/server/events/action-events", () => ({ logActionEvent: vi.fn() }));
vi.mock("~/features/docs-index/data/docs.queries.search", () => ({ searchDocs: vi.fn() }));

const { createNote, editNote, updateNote } = await import("./notes-write");
const { getNotes } = await import("./notes-read");

const ctx = {
  origin: "https://notes.test",
  actorId: "chatgpt:test",
  scopes: ["notes:read", "notes:write"],
  scopeChallenge: "",
};

describe.skipIf(!enabled)("connector note writes (database)", () => {
  client.current = enabled ? new PrismaClient({ datasources: { db: { url } } }) : null;
  const prisma = () => client.current!;
  const docIds: string[] = [];
  const create = async (markdown: string) => {
    const note = await createNote(ctx, { title: `MCP write ${Date.now()}`, markdown });
    docIds.push(note.id);
    return note;
  };
  const read = async (id: string) => (await getNotes(ctx, { ids: [id] })).notes[0];

  afterAll(async () => {
    if (!client.current) return;
    await prisma().taskItem.deleteMany({ where: { sourceDocId: { in: docIds } } });
    await prisma().doc.deleteMany({ where: { id: { in: docIds } } });
    await prisma().$disconnect();
  });

  it("writes - [ ] lines as plain checkboxes, makes no task, and says how to make one", async () => {
    const note = await create("Plan\n\n- [ ] Draft the brief\n- [x] Book the room");
    expect(await prisma().taskItem.count({ where: { sourceDocId: note.id } })).toBe(0);
    expect(note.tasks).toBeUndefined();
    expect(note.notice).toMatch(/2 new checkbox lines.*tasks_create with noteId/);
    const markdown = (await read(note.id)).markdown;
    expect(markdown).toMatch(/^- \[ \] Draft the brief \^\w+$/m);
    expect(markdown).toMatch(/^- \[x\] Book the room \^\w+$/m);
  });

  it("reads a task block as {{task:id}} text, and a round trip keeps the task and its status", async () => {
    const note = await create("Plan\n\n{{task}} Ship **it**");
    const [task] = await prisma().taskItem.findMany({ where: { sourceDocId: note.id } });
    expect(task).toMatchObject({ title: "Ship it", status: "waiting" });
    const appUrl = `https://notes.test/tasks/${task.id}`;
    expect(note.tasks).toMatchObject([{ id: task.id, created: true, appUrl }]);
    await prisma().taskItem.update({ where: { id: task.id }, data: { status: "complete" } });

    const got = await read(note.id);
    expect(got.markdown).toMatch(new RegExp(`^\\{\\{task:${task.id}\\}\\} Ship \\*\\*it\\*\\* \\^\\w+$`, "m"));
    expect(got.tasks).toEqual([
      expect.objectContaining({ id: task.id, title: "Ship it", status: "complete", appUrl }),
    ]);
    await updateNote(ctx, { id: note.id, markdown: got.markdown });
    const after = await prisma().doc.findUniqueOrThrow({ where: { id: note.id } });
    const block = (after.content as any).content[1];
    expect(block).toMatchObject({ type: "taskRef", attrs: { taskId: task.id, status: "complete" } });
    expect(await prisma().taskItem.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({
      status: "complete",
      title: "Ship it",
      sourceDocId: note.id,
    });
  });

  it("keeps the task when an agent writes its block back as a - [ ] line", async () => {
    const note = await create("{{task}} Ship it");
    const [task] = await prisma().taskItem.findMany({ where: { sourceDocId: note.id } });
    const blockId = (await read(note.id)).markdown.match(/\^(\w+)/)![1];

    await editNote(ctx, { id: note.id, edits: [{ op: "replace", blockId, markdown: "- [x] Ship it today" }] });
    const after = await prisma().taskItem.findMany({ where: { sourceDocId: note.id } });
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: task.id, status: "complete", title: "Ship it today" });

    // A full rewrite matches the line by text.
    await updateNote(ctx, { id: note.id, markdown: "Intro\n\n- [ ] Ship it today\n- [ ] Brand new" });
    const reopened = await prisma().taskItem.findUniqueOrThrow({ where: { id: task.id } });
    expect(reopened).toMatchObject({ status: "waiting", sourceDocId: note.id });
    expect(await prisma().taskItem.count({ where: { sourceDocId: note.id } })).toBe(1);
    expect((await read(note.id)).markdown).toMatch(/^- \[ \] Brand new/m);
  });

  it("keeps a task block's links, tags, and hard breaks when another block is edited", async () => {
    const target = await create("Bob's note");
    const note = await create(`Intro\n\n{{task}} Call [[Bob|${target.id}]] about #budget<br>soon`);
    const blockId = (await read(note.id)).markdown.match(/^Intro \^(\w+)/m)![1];
    const stored = async () => ((await prisma().doc.findUniqueOrThrow({ where: { id: note.id } })).content as any).content[1];
    const before = await stored();
    expect(before.content.map((n: any) => n.type)).toEqual(["text", "noteLink", "text", "tag", "hardBreak", "text"]);

    await editNote(ctx, { id: note.id, edits: [{ op: "replace", blockId, markdown: "Intro, edited" }] });
    expect((await stored()).content).toEqual(before.content);

    // The next full rewrite keeps the line whole.
    await updateNote(ctx, { id: note.id, markdown: (await read(note.id)).markdown });
    expect((await stored()).content.map((n: any) => n.type)).toEqual(before.content.map((n: any) => n.type));
  });

  it("refuses a {{task:id}} line for a task that does not exist, and fills a bare one from the task", async () => {
    await expect(create("{{task:not_a_task_id}}")).rejects.toThrow(/names a task that does not exist/);
    const source = await create("{{task}} Call Will");
    const [task] = await prisma().taskItem.findMany({ where: { sourceDocId: source.id } });
    const note = await create(`Moved here\n\n{{task:${task.id}}}`);
    const content = (await prisma().doc.findUniqueOrThrow({ where: { id: note.id } })).content as any;
    expect(content.content[1]).toMatchObject({
      type: "taskRef",
      attrs: { taskId: task.id },
      content: [{ type: "text", text: "Call Will" }],
    });
  });

  it("warns when one write files a procedure as many Inbox tasks", async () => {
    const steps = Array.from({ length: 9 }, (_, i) => `{{task}} Step ${i + 1}`).join("\n");
    const note = await create(`Replace the fan motor tonight.\n\n${steps}`);
    expect(note.tasks).toHaveLength(9);
    expect(note.notice).toMatch(/added 9 tasks/);
    const blockId = (await read(note.id)).markdown.match(/Step 1 \^(\w+)/)![1];
    const edited = await editNote(ctx, {
      id: note.id,
      edits: [{ op: "insert_after", blockId, markdown: "1. Turn off the breaker" }],
    });
    expect(edited.tasks?.every((t) => !t.created)).toBe(true);
    expect(edited.notice).toBeUndefined();
  });

  it("writes [[links]] and #tags as real links and tags", async () => {
    const target = await create("Target note");
    const note = await create(`See [[Target|${target.id}]] for #launch prep.`);
    const links = await prisma().docLink.findMany({ where: { sourceDocId: note.id } });
    expect(links.map((l) => l.targetDocId)).toEqual([target.id]);
    const blocks = await prisma().docBlock.findMany({ where: { docId: note.id } });
    expect(blocks.flatMap((b) => b.tags)).toEqual(["launch"]);
    expect((await read(note.id)).markdown).toContain(`|${target.id}]] for #launch`);
  });

  it("refuses links to notes that do not exist", async () => {
    await expect(create("See [[Ghost|nope_not_a_note]]")).rejects.toThrow(/does not exist/);
  });
});

import type { Prisma } from "@prisma/client";
import type { ProjectedTask } from "~/lib/note-content/project";
import { nodeText } from "~/lib/note-content/markdown";
import type { NoteDoc, NoteNode } from "~/lib/note-content/types";
import { prisma } from "~/server/db";

type Tx = Prisma.TransactionClient;

export const INBOX_LIST_NAME = "Inbox";

/**
 * The list new inline tasks go into, created on first use. An advisory lock
 * keeps two tasks created at the same moment from making two Inbox lists.
 */
export async function ensureInboxList(): Promise<string> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('visual-notes:inbox-list'))`;
    const existing = await tx.taskList.findFirst({
      where: { name: INBOX_LIST_NAME },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    if (existing) return existing.id;
    const max = await tx.taskList.aggregate({ _max: { sortOrder: true } });
    const created = await tx.taskList.create({
      data: { name: INBOX_LIST_NAME, sortOrder: (max._max.sortOrder ?? -1) + 1 },
      select: { id: true },
    });
    console.info("[inline-tasks] created Inbox list %s", created.id);
    return created.id;
  });
}

/**
 * Points every task referenced in the note back at its block, copies the
 * note's text into the task title, and detaches tasks whose block
 * was removed (the task itself is kept).
 */
export async function syncInlineTasks(tx: Tx, docId: string, tasks: ProjectedTask[]) {
  const ids = tasks.map((t) => t.taskId);
  const existing = ids.length
    ? await tx.taskItem.findMany({
        where: { id: { in: ids } },
        select: { id: true, title: true, sourceDocId: true, sourceBlockId: true },
      })
    : [];
  const byId = new Map(existing.map((t) => [t.id, t]));
  for (const task of tasks) {
    const row = byId.get(task.taskId);
    if (!row) continue;
    const title = task.text || row.title;
    if (
      row.sourceDocId === docId &&
      row.sourceBlockId === task.blockId &&
      row.title === title
    ) {
      continue;
    }
    await tx.taskItem.update({
      where: { id: task.taskId },
      data: { sourceDocId: docId, sourceBlockId: task.blockId, title },
    });
  }
  await tx.taskItem.updateMany({
    where: { sourceDocId: docId, ...(ids.length ? { id: { notIn: ids } } : {}) },
    data: { sourceDocId: null, sourceBlockId: null },
  });
}

/**
 * Refreshes each task line from its TaskItem: status always, text when the
 * task was renamed elsewhere (e.g. in Tasks). Returns a new document.
 */
export async function resolveTaskRefs(doc: NoteDoc): Promise<NoteDoc> {
  const ids: string[] = [];
  const collect = (node: NoteNode) => {
    if (node.type === "taskRef" && node.attrs?.taskId) ids.push(String(node.attrs.taskId));
    node.content?.forEach(collect);
  };
  collect(doc);
  if (ids.length === 0) return doc;
  const rows = await prisma.taskItem.findMany({
    where: { id: { in: ids } },
    select: { id: true, status: true, title: true },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const visit = (node: NoteNode): NoteNode => {
    if (node.type === "taskRef" && node.attrs?.taskId) {
      const row = byId.get(String(node.attrs.taskId));
      if (!row) return node;
      // Same text the index copies into the title, so a block with links,
      // tags, or hard breaks keeps its content unless the task was renamed.
      const renamed = row.title.trim() && row.title !== taskText(node);
      return {
        ...node,
        attrs: { ...node.attrs, status: row.status },
        ...(renamed ? { content: [{ type: "text", text: row.title }] } : {}),
      };
    }
    if (!node.content) return node;
    return { ...node, content: node.content.map(visit) };
  };
  return visit(doc) as NoteDoc;
}

const isDone = (status: unknown) => status === "complete" || status === "cancelled";

/**
 * Backs the task blocks of a note write with real TaskItems. A
 * `{{task}} text` block (no taskId yet) keeps the task of the task block it
 * replaced (same block id, else same text), or else gets a new Inbox task.
 * A plain checkbox (`- [ ] text`) never makes a task, but one written over a
 * task block (same block id, else same text, and that task is not still in
 * the note) stays that task, and its checkbox sets the task's status: an
 * agent that rewrites a note in the old dialect keeps its tasks. Last, every
 * task block takes its status from its task, and an empty one its title.
 */
export async function materializeTaskRefs(
  tx: Tx,
  input: { previous: NoteDoc | null; next: NoteDoc; docId?: string | null },
): Promise<NoteDoc> {
  const byBlock = new Map<string, string>();
  const byText = new Map<string, string[]>();
  const kept = new Set<string>();
  const collect = (node: NoteNode, into: "previous" | "next") => {
    if (node.type === "taskRef" && node.attrs?.taskId) {
      const taskId = String(node.attrs.taskId);
      if (into === "next") kept.add(taskId);
      else {
        if (node.attrs.id) byBlock.set(String(node.attrs.id), taskId);
        const text = taskText(node);
        byText.set(text, [...(byText.get(text) ?? []), taskId]);
      }
    }
    node.content?.forEach((child) => collect(child, into));
  };
  if (input.previous) collect(input.previous, "previous");
  collect(input.next, "next");

  const pending: NoteNode[] = [];
  const visit = (node: NoteNode) => {
    if (node.type === "taskRef" && !node.attrs?.taskId) pending.push(node);
    if (node.type === "checkItem" && byText.size) pending.push(node);
    node.content?.forEach(visit);
  };
  visit(input.next);

  const claim = (node: NoteNode): string | null => {
    const fromBlock = node.attrs?.id ? byBlock.get(String(node.attrs.id)) : undefined;
    if (fromBlock && !kept.has(fromBlock)) return fromBlock;
    const sameText = (byText.get(taskText(node)) ?? []).find((id) => !kept.has(id));
    return sameText ?? null;
  };

  let listId: string | null = null;
  const assigned = new Map<NoteNode, { taskId: string; status: string }>();
  for (const node of pending) {
    const checkbox = node.type === "checkItem";
    const done = checkbox ? Boolean(node.attrs?.checked) : isDone(node.attrs?.status);
    const want = done ? "complete" : "waiting";
    const reused = claim(node);
    if (reused) {
      kept.add(reused);
      const row = await tx.taskItem.findUnique({ where: { id: reused }, select: { status: true } });
      if (row) {
        // A `{{task}}` line carries no status, so it keeps the task's.
        const status = !checkbox || isDone(row.status) === done ? row.status : want;
        if (status !== row.status) {
          // Same closing fields as ticking the box in the editor.
          await tx.taskItem.update({
            where: { id: reused },
            data: isDone(status)
              ? { status, closedAt: new Date() }
              : { status, closedAt: null, closingNote: null },
          });
        }
        assigned.set(node, { taskId: reused, status });
        continue;
      }
    }
    if (checkbox || !taskText(node)) continue;
    listId ??= await ensureInboxList();
    const count = await tx.taskItem.count({ where: { listId, parentTaskId: null } });
    const created = await tx.taskItem.create({
      data: {
        listId,
        title: taskText(node),
        status: want,
        sortOrder: count,
        sourceDocId: input.docId ?? null,
      },
      select: { id: true },
    });
    kept.add(created.id);
    assigned.set(node, { taskId: created.id, status: want });
  }
  if (assigned.size) console.info("[inline-tasks] materialized %d task line(s)", assigned.size);

  const ids = [...kept];
  const rows = ids.length
    ? await tx.taskItem.findMany({
        where: { id: { in: ids } },
        select: { id: true, status: true, title: true },
      })
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const rewrite = (node: NoteNode): NoteNode => {
    const hit = assigned.get(node);
    const taskNode: NoteNode | null = hit
      ? {
          type: "taskRef",
          attrs: { id: node.attrs?.id ?? null, taskId: hit.taskId, status: hit.status },
          ...(node.content ? { content: node.content } : {}),
        }
      : node.type === "taskRef" && node.attrs?.taskId
        ? node
        : null;
    if (!taskNode) return node.content ? { ...node, content: node.content.map(rewrite) } : node;
    const row = byId.get(String(taskNode.attrs?.taskId));
    if (!row) return taskNode;
    const empty = !taskNode.content?.length && row.title.trim();
    return {
      ...taskNode,
      attrs: { ...taskNode.attrs, status: row.status },
      ...(empty ? { content: [{ type: "text", text: row.title }] } : {}),
    };
  };
  return rewrite(input.next) as NoteDoc;
}

const taskText = (node: NoteNode) => nodeText(node).trim();

import { createHash, randomUUID } from "crypto";
import { prisma } from "~/server/db";
import { logActionEvent } from "~/server/events/action-events";
import type { NoteDoc } from "~/lib/note-content/types";
import {
  applyBlockOps,
  listBlockIds,
  UnknownBlockError,
  type BlockOp,
} from "~/lib/note-content/block-ops";
import { toMarkdown } from "~/lib/note-content/markdown";
import { rebuildNoteIndex } from "~/server/notes/note-index";
import {
  contentColumns,
  readNoteContent,
  revisionSnapshot,
} from "~/server/notes/note-store";
import { writeNoteContent } from "~/server/notes/note-write";
import {
  materializeTaskRefs,
  resolveTaskRefs,
} from "~/server/notes/inline-tasks";
import {
  collectionViewIds,
  noteLinkTargets,
  taskRefIds,
} from "~/lib/note-content/note-markdown";
import type { NoteNode } from "~/lib/note-content/types";
import { appendBlocks, contentFromMarkdown } from "./note-content";
import { storeInlineImages } from "./note-images";
import { describeFileAttachments } from "./note-files";
import {
  agentContext,
  CHATGPT_SOURCE,
  ConnectorError,
  noteAppUrl,
  nothingWritten,
  type ConnectorContext,
} from "./shared";
import { normalizeNotePath } from "./paths";
import { reportNoteTasks, type NoteTaskReport } from "./note-write-tasks";
import { scheduleEmbeddingRefresh } from "~/server/notes/embedding-refresh";
import { publishAppChange } from "~/server/note-events";

const hasTaskLines = (markdown: string) => /^\{\{task[:}]/m.test(markdown);

export type WriteResult = {
  id: string;
  title: string;
  path: string | null;
  appUrl: string;
  version: number;
} & NoteTaskReport;

export type CreateResult = WriteResult & {
  pathIsNew: boolean;
  deduplicated: boolean;
};

function sha256(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

async function countVersions(docId: string): Promise<number> {
  return (await prisma.docRevision.count({ where: { docId } })) + 1;
}

async function isExistingPath(path: string): Promise<boolean> {
  const match = await prisma.doc.findFirst({
    where: { OR: [{ path }, { path: { startsWith: `${path}.` } }] },
    select: { id: true },
  });
  return Boolean(match);
}

/**
 * Refuses new links to missing notes, new embeds of missing collection
 * views, and new `{{task:id}}` lines for missing tasks. References already
 * in `previous` are left as they are.
 */
async function assertReferencesExist(
  blocks: NoteNode[],
  previous: NoteNode[] = [],
): Promise<void> {
  const had = new Set([
    ...noteLinkTargets(previous),
    ...collectionViewIds(previous),
    ...taskRefIds(previous),
  ]);
  const docIds = noteLinkTargets(blocks).filter((id) => !had.has(id));
  const viewIds = collectionViewIds(blocks).filter((id) => !had.has(id));
  const taskIds = taskRefIds(blocks).filter((id) => !had.has(id));
  const [docs, views, tasks] = await Promise.all([
    docIds.length
      ? prisma.doc.findMany({
          where: { id: { in: docIds } },
          select: { id: true },
        })
      : [],
    viewIds.length
      ? prisma.collectionView.findMany({
          where: { id: { in: viewIds }, collection: { deletedAt: null } },
          select: { id: true },
        })
      : [],
    taskIds.length
      ? prisma.taskItem.findMany({
          where: { id: { in: taskIds } },
          select: { id: true },
        })
      : [],
  ]);
  const foundDocs = new Set(docs.map((d) => d.id));
  const foundViews = new Set(views.map((v) => v.id));
  const foundTasks = new Set(tasks.map((t) => t.id));
  const problems = [
    ...docIds
      .filter((id) => !foundDocs.has(id))
      .map((id) => `[[…|${id}]] links to a note that does not exist`),
    ...viewIds
      .filter((id) => !foundViews.has(id))
      .map((id) => `{{collection-view:${id}}} is not a collection view`),
    ...taskIds
      .filter((id) => !foundTasks.has(id))
      .map(
        (id) =>
          `{{task:${id}}} names a task that does not exist; create it with tasks_create and noteId`,
      ),
  ];
  if (problems.length) {
    throw new ConnectorError("invalid", nothingWritten(problems));
  }
}

export async function createNote(
  ctx: ConnectorContext,
  input: {
    title: string;
    path?: string;
    markdown: string;
    idempotencyKey?: string;
  },
  options: { allowEmptyBody?: boolean } = {},
): Promise<CreateResult> {
  const title = input.title.trim();
  if (!title) throw new ConnectorError("invalid", "title is required");
  if (!input.markdown.trim() && !options.allowEmptyBody)
    throw new ConnectorError("invalid", "markdown is required");
  const path = normalizeNotePath(input.path);
  const key = input.idempotencyKey?.trim() || randomUUID();

  const existing = await prisma.doc.findUnique({
    where: {
      originalSource_originalContentId: {
        originalSource: CHATGPT_SOURCE,
        originalContentId: key,
      },
    },
    select: { id: true, title: true, path: true },
  });
  if (existing) {
    return {
      ...existing,
      appUrl: noteAppUrl(ctx, existing.id),
      version: await countVersions(existing.id),
      pathIsNew: false,
      deduplicated: true,
    };
  }

  const pathIsNew = path ? !(await isExistingPath(path)) : false;
  const parsed = contentFromMarkdown(await storeInlineImages(input.markdown));
  await assertReferencesExist(parsed.content ?? []);
  await describeFileAttachments(parsed.content ?? []);
  let written = parsed as NoteDoc;
  const created = await prisma.$transaction(async (tx) => {
    // `{{task}}` lines become Inbox tasks; the index rebuild points them at the note.
    const content = await materializeTaskRefs(tx, {
      previous: null,
      next: parsed,
    });
    written = content;
    const columns = contentColumns(content);
    const row = await tx.doc.create({
      data: {
        title,
        path,
        ...columns,
        contentVersion: 1,
        originalSource: CHATGPT_SOURCE,
        originalContentId: key,
        contentHash: sha256(columns.markdown),
      },
      select: { id: true, title: true, path: true },
    });
    await rebuildNoteIndex(tx, row.id, content);
    return row;
  });
  await logActionEvent({
    eventType: "doc.create",
    entityType: "doc",
    entityId: created.id,
    relatedDocId: created.id,
    payload: { source: CHATGPT_SOURCE, hasPath: Boolean(path), pathIsNew },
    context: agentContext(ctx),
  });
  scheduleEmbeddingRefresh();
  if (hasTaskLines(input.markdown)) publishAppChange("tasks", null);
  return {
    ...created,
    appUrl: noteAppUrl(ctx, created.id),
    version: 1,
    pathIsNew,
    deduplicated: false,
    ...(await reportNoteTasks(ctx, null, written)),
  };
}

const noteSelect = {
  id: true,
  title: true,
  path: true,
  html: true,
  markdown: true,
  content: true,
  originalSource: true,
} as const;

async function loadNote(id: string) {
  const doc = await prisma.doc.findUnique({
    where: { id },
    select: noteSelect,
  });
  if (!doc) throw new ConnectorError("not_found", `No note with id ${id}`);
  return doc;
}

type LoadedNote = Awaited<ReturnType<typeof loadNote>>;

/** Snapshots the current note, then applies the change, in one transaction. */
async function applyNoteEdit(
  ctx: ConnectorContext,
  doc: LoadedNote,
  reason:
    | "chatgpt.update"
    | "chatgpt.append"
    | "chatgpt.edit"
    | "chatgpt.attach",
  changes: {
    title?: string;
    path?: string | null;
    /** New content computed from the note's current blocks. */
    content?: (current: NoteDoc) => NoteDoc;
  },
): Promise<WriteResult> {
  const extra = {
    ...(changes.title !== undefined ? { title: changes.title } : {}),
    ...(changes.path !== undefined ? { path: changes.path } : {}),
  };
  let touchesTasks = false;
  // Set inside the transaction; `as` keeps TS from narrowing it to null.
  let taskDocs = null as { previous: NoteDoc; next: NoteDoc } | null;
  const updated = await prisma.$transaction(async (tx) => {
    // Lock and re-read inside the transaction so edits apply to the latest
    // blocks, not a copy read before a concurrent save.
    const [locked] = await tx.$queryRaw<
      {
        content: unknown;
        html: string;
        markdown: string;
        title: string;
        path: string | null;
      }[]
    >`SELECT "content", "html", "markdown", "title", "path" FROM "Doc" WHERE "id" = ${doc.id} FOR UPDATE`;
    if (!locked)
      throw new ConnectorError("not_found", `No note with id ${doc.id}`);
    await tx.docRevision.create({
      data: {
        docId: doc.id,
        ...revisionSnapshot(locked),
        actorType: "chatgpt",
        reason,
      },
    });
    if (!changes.content) {
      return tx.doc.update({
        where: { id: doc.id },
        data: extra,
        select: { id: true, title: true, path: true },
      });
    }
    // Task lines store their text as of the last note save; a rename in
    // Tasks lives only on the TaskItem. Start from the current text so this
    // edit does not copy the old text back over the rename.
    const current = await resolveTaskRefs(readNoteContent(locked));
    const proposed = changes.content(current);
    await assertReferencesExist(proposed.content ?? [], current.content ?? []);
    await describeFileAttachments(
      proposed.content ?? [],
      current.content ?? [],
    );
    const next = await materializeTaskRefs(tx, {
      previous: current,
      next: proposed,
      docId: doc.id,
    });
    touchesTasks = [current, next].some((d) =>
      JSON.stringify(d).includes('"taskRef"'),
    );
    taskDocs = { previous: current, next };
    await writeNoteContent(tx, {
      docId: doc.id,
      doc: next,
      actorType: "chatgpt",
      extra: { ...extra, contentHash: sha256(toMarkdown(next)) },
    });
    return tx.doc.findUniqueOrThrow({
      where: { id: doc.id },
      select: { id: true, title: true, path: true },
    });
  });
  await logActionEvent({
    eventType: "doc.update",
    entityType: "doc",
    entityId: doc.id,
    relatedDocId: doc.id,
    payload: {
      source: CHATGPT_SOURCE,
      reason,
      fieldsChanged: Object.keys(changes).filter(
        (field) => changes[field as keyof typeof changes] !== undefined,
      ),
    },
    context: agentContext(ctx),
  });
  scheduleEmbeddingRefresh();
  if (touchesTasks) publishAppChange("tasks", null);
  return {
    ...updated,
    appUrl: noteAppUrl(ctx, doc.id),
    version: await countVersions(doc.id),
    ...(taskDocs
      ? await reportNoteTasks(ctx, taskDocs.previous, taskDocs.next)
      : {}),
  };
}

export async function updateNote(
  ctx: ConnectorContext,
  input: { id: string; title?: string; path?: string; markdown?: string },
): Promise<WriteResult> {
  const title = input.title?.trim();
  if (input.title !== undefined && !title)
    throw new ConnectorError("invalid", "title cannot be empty");
  if (input.markdown !== undefined && !input.markdown.trim()) {
    throw new ConnectorError("invalid", "markdown cannot be empty");
  }
  if (
    title === undefined &&
    input.path === undefined &&
    input.markdown === undefined
  ) {
    throw new ConnectorError(
      "invalid",
      "Nothing to update: pass title, path, or markdown",
    );
  }
  const doc = await loadNote(input.id);
  const markdown =
    input.markdown === undefined
      ? undefined
      : await storeInlineImages(input.markdown);
  return applyNoteEdit(ctx, doc, "chatgpt.update", {
    title,
    path: input.path === undefined ? undefined : normalizeNotePath(input.path),
    content:
      markdown === undefined ? undefined : () => contentFromMarkdown(markdown),
  });
}

export async function appendToNote(
  ctx: ConnectorContext,
  input: { id: string; markdown: string },
): Promise<WriteResult> {
  if (!input.markdown.trim())
    throw new ConnectorError("invalid", "markdown is required");
  const doc = await loadNote(input.id);
  const markdown = await storeInlineImages(input.markdown);
  return applyNoteEdit(ctx, doc, "chatgpt.append", {
    content: (current) => appendBlocks(current, markdown),
  });
}

export type BlockEdit = {
  op: "replace" | "insert_after" | "delete";
  blockId: string;
  markdown?: string;
};

/**
 * Applies block-addressed edits (ids from notes_get's `^id` tags) without
 * touching any other block.
 */
export async function editNote(
  ctx: ConnectorContext,
  input: { id: string; edits: BlockEdit[] },
): Promise<WriteResult> {
  if (input.edits.length === 0)
    throw new ConnectorError("invalid", "edits must not be empty");
  for (const edit of input.edits) {
    if (edit.op !== "delete" && !edit.markdown?.trim()) {
      throw new ConnectorError(
        "invalid",
        `${edit.op} on ${edit.blockId} needs markdown`,
      );
    }
  }
  const doc = await loadNote(input.id);
  const ops: BlockOp[] = [];
  for (const edit of input.edits) {
    if (edit.op === "delete") {
      ops.push({ op: "delete", blockId: edit.blockId });
      continue;
    }
    const markdown = await storeInlineImages(edit.markdown!);
    ops.push({
      op: edit.op,
      blockId: edit.blockId,
      blocks: contentFromMarkdown(markdown).content ?? [],
    });
  }
  return applyNoteEdit(ctx, doc, "chatgpt.edit", {
    content: (current) => {
      try {
        return applyBlockOps(current, ops);
      } catch (e) {
        if (e instanceof UnknownBlockError) {
          const valid = listBlockIds(current).slice(0, 60).join(", ");
          throw new ConnectorError(
            "invalid",
            `Unknown block id ${e.blockId}. Call notes_get again for current ids. Valid ids: ${valid}`,
          );
        }
        throw e;
      }
    },
  });
}

export type AttachResult = WriteResult & {
  /** Block id of each attachment, in the order given; reused when already there. */
  blockIds: string[];
  /** Srcs that were already in the note, so no second block was added. */
  alreadyAttached: string[];
};

const srcOf = (node: NoteNode) => String(node.attrs?.src ?? "");

/**
 * Adds attachment blocks to a note. It only adds blocks, never changes what
 * is there, and keeps a revision like every agent edit. A file already in
 * the note is not added twice.
 */
export async function attachToNote(
  ctx: ConnectorContext,
  input: { id: string; markdown: string[]; afterBlockId?: string },
): Promise<AttachResult> {
  const doc = await loadNote(input.id);
  const blocks = input.markdown.map(
    (markdown) => contentFromMarkdown(markdown).content?.[0],
  );
  const blockIds: string[] = [];
  const alreadyAttached: string[] = [];
  const result = await applyNoteEdit(ctx, doc, "chatgpt.attach", {
    content: (current) => {
      const existing = new Map<string, string>();
      for (const node of current.content ?? []) {
        const src = srcOf(node);
        if (src && node.attrs?.id) existing.set(src, String(node.attrs.id));
      }
      const added: NoteNode[] = [];
      blockIds.length = 0;
      alreadyAttached.length = 0;
      for (const block of blocks) {
        if (!block) continue;
        const src = srcOf(block);
        const found = existing.get(src);
        if (found) {
          blockIds.push(found);
          alreadyAttached.push(src);
          continue;
        }
        existing.set(src, String(block.attrs?.id));
        blockIds.push(String(block.attrs?.id));
        added.push(block);
      }
      if (!added.length) return current;
      if (!input.afterBlockId) {
        return { ...current, content: [...(current.content ?? []), ...added] };
      }
      try {
        return applyBlockOps(current, [
          { op: "insert_after", blockId: input.afterBlockId, blocks: added },
        ]);
      } catch (e) {
        if (e instanceof UnknownBlockError) {
          throw new ConnectorError(
            "invalid",
            `Unknown block id ${e.blockId}. Call notes_get for current ids, or leave afterBlockId out to add at the end.`,
          );
        }
        throw e;
      }
    },
  });
  return { ...result, blockIds, alreadyAttached };
}

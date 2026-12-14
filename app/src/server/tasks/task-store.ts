import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "~/server/db";
import { publishAppChange } from "~/server/note-events";
import { ensureInboxList } from "~/server/notes/inline-tasks";
import {
  sortNow,
  TASK_IMPORTANCES,
  todayKeyAt,
} from "~/services/tasks/rank-now";
import { labelSlug, normalizeLabels } from "~/services/tasks/task-labels";
import { TASK_STATUSES } from "~/services/tasks/tasks.types";
import { ensureLabels } from "./label-store";

// Task writes shared by the Tasks page (router actions in
// services/tasks/tasks.actions.ts) and the MCP connector. Every write tells
// open tabs through an `app:changed` tasks event. Tags are label names: a
// write stores them in kebab-case and adds any the label list lacks, so the
// MCP connector checks them against the list before it calls in here.

type Tx = Prisma.TransactionClient;

/**
 * Runs first inside a write's transaction, so a check it makes (and any lock
 * it takes) holds until the write commits. It throws to refuse the write.
 */
export type WriteGuard = (tx: Tx) => Promise<void>;

const statusEnum = z.enum(TASK_STATUSES);
const CLOSED = new Set<string>(["complete", "cancelled"]);
const importanceEnum = z.enum(TASK_IMPORTANCES);
const notesInput = z.string().max(20_000);
const idString = z.string().min(1);

const metaInput = z.record(z.string().max(128), z.string().max(4000));

export const createTaskInput = z.object({
  /** Inbox when omitted. */
  listId: idString.optional(),
  /** Who files it; the page's actions leave it out. */
  createdVia: z.enum(["mcp", "ui"]).optional(),
  title: z.string().min(1).max(4000),
  notes: notesInput.optional().nullable(),
  importance: importanceEnum.optional(),
  status: statusEnum.optional(),
  dueDate: z.string().optional().nullable(),
  durationMinutes: z
    .number()
    .int()
    .min(1)
    .max(60 * 24 * 30)
    .optional()
    .nullable(),
  tags: z.array(z.string().max(80)).optional(),
  meta: metaInput.optional().nullable(),
  parentTaskId: z.string().optional().nullable(),
  targetIndex: z.number().int().min(0).optional(),
});

export const updateTaskInput = z.object({
  id: idString,
  title: z.string().min(1).max(4000).optional(),
  notes: notesInput.optional().nullable(),
  importance: importanceEnum.optional(),
  status: statusEnum.optional(),
  dueDate: z.string().optional().nullable(),
  durationMinutes: z
    .number()
    .int()
    .min(1)
    .max(60 * 24 * 30)
    .optional()
    .nullable(),
  tags: z.array(z.string().max(80)).optional(),
  meta: metaInput.optional().nullable(),
  /** Why the task was closed; kept only when status is complete or cancelled. */
  closingNote: z.string().max(2000).optional().nullable(),
});

export const deleteTaskInput = z.object({ id: idString });

export const moveTaskInput = z.object({
  taskId: idString,
  targetParentTaskId: z.string().optional().nullable(),
  targetIndex: z.number().int().min(0),
});

const parseDueDate = (value: string | null | undefined): Date | null => {
  if (value === undefined) return null;
  if (value === null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new Error("Invalid dueDate format; expected YYYY-MM-DD");
  }
  const parsed = new Date(`${trimmed}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("Invalid dueDate");
  }
  return parsed;
};

const normalizeMeta = (
  input: Record<string, string> | null | undefined,
): Record<string, string> | null => {
  if (input === undefined || input === null) return null;
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    const normalizedKey = key.trim();
    if (!normalizedKey) continue;
    result[normalizedKey] = value.trim();
  }
  return Object.keys(result).length > 0 ? result : null;
};

const toPrismaMeta = (meta: Record<string, string> | null) =>
  meta ? (meta as Prisma.InputJsonValue) : Prisma.DbNull;

const clampIndex = (index: number, size: number) =>
  Math.max(0, Math.min(index, size));

/**
 * The list a new task joins: its parent's, then the one asked for, then
 * Inbox. A subtask must share its parent's list.
 */
const listForNewTask = async (
  listId: string | undefined,
  parentTaskId: string | null,
): Promise<string> => {
  if (!parentTaskId) return listId ?? (await ensureInboxList());
  const parent = await prisma.taskItem.findUnique({
    where: { id: parentTaskId },
    select: { id: true, listId: true },
  });
  if (!parent || (listId && parent.listId !== listId)) {
    throw new Error("Invalid parent task");
  }
  return parent.listId;
};

const assertNoCycle = async (
  taskId: string,
  targetParentTaskId: string | null,
  listId: string,
) => {
  let cursor = targetParentTaskId;
  while (cursor) {
    if (cursor === taskId) throw new Error("Cannot parent a task under itself");
    const row = await prisma.taskItem.findUnique({
      where: { id: cursor },
      select: { id: true, listId: true, parentTaskId: true },
    });
    if (!row || row.listId !== listId) {
      throw new Error("Invalid parent task");
    }
    cursor = row.parentTaskId;
  }
};

export async function createTask(
  payload: z.infer<typeof createTaskInput>,
  guard?: WriteGuard,
) {
  const input = createTaskInput.parse(payload);
  const parentTaskId = input.parentTaskId?.trim() || null;
  const listId = await listForNewTask(input.listId, parentTaskId);

  const dueDate = parseDueDate(input.dueDate);
  const tags = normalizeLabels(input.tags);
  const meta = normalizeMeta(input.meta);

  const created = await prisma.$transaction(async (tx) => {
    await guard?.(tx);
    await ensureLabels(tx, tags);
    const siblings = await tx.taskItem.findMany({
      where: { listId, parentTaskId },
      select: { id: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });

    const targetIndex = clampIndex(
      input.targetIndex ?? siblings.length,
      siblings.length,
    );

    const createdTask = await tx.taskItem.create({
      data: {
        listId,
        createdVia: input.createdVia ?? "ui",
        title: input.title.trim(),
        notes: input.notes?.trim() || null,
        importance: input.importance ?? "normal",
        status: input.status ?? "waiting",
        dueDate,
        durationMinutes: input.durationMinutes ?? null,
        tags,
        meta: toPrismaMeta(meta),
        parentTaskId,
        sortOrder: siblings.length,
      },
      select: { id: true },
    });

    // An append needs no renumbering. Inbox holds every agent and quick-add
    // task, so renumbering it on each create was slow and raced deletes.
    if (targetIndex === siblings.length) return createdTask;

    const orderedIds = siblings.map((item) => item.id);
    orderedIds.splice(targetIndex, 0, createdTask.id);

    for (const [index, id] of orderedIds.entries()) {
      await tx.taskItem.update({
        where: { id },
        data: { sortOrder: index, parentTaskId },
        select: { id: true },
      });
    }

    return createdTask;
  });

  publishAppChange("tasks", [listId]);
  return { id: created.id, listId };
}

export async function updateTask(payload: z.infer<typeof updateTaskInput>) {
  return (await updateTasks([payload]))[0]!;
}

/** Applies every update in one transaction: all of them land, or none. */
export async function updateTasks(
  payloads: z.infer<typeof updateTaskInput>[],
  guard?: WriteGuard,
) {
  const inputs = payloads.map((payload) => updateTaskInput.parse(payload));
  const results = await prisma.$transaction(async (tx) => {
    await guard?.(tx);
    const out: { id: string; updatedAt: Date; listId: string }[] = [];
    for (const input of inputs) out.push(await applyTaskUpdate(tx, input));
    return out;
  });
  publishAppChange("tasks", [...new Set(results.map((r) => r.listId))]);
  return results.map((r) => ({
    id: r.id,
    updatedAt: r.updatedAt.toISOString(),
  }));
}

async function applyTaskUpdate(tx: Tx, input: z.infer<typeof updateTaskInput>) {
  const existing = await tx.taskItem.findUnique({
    where: { id: input.id },
    select: { id: true, listId: true, status: true },
  });
  if (!existing) throw new Error("Task not found");

  const updates: {
    title?: string;
    notes?: string | null;
    importance?: z.infer<typeof importanceEnum>;
    status?: z.infer<typeof statusEnum>;
    dueDate?: Date | null;
    durationMinutes?: number | null;
    tags?: string[];
    meta?: Prisma.InputJsonValue | Prisma.NullTypes.DbNull;
    closingNote?: string | null;
    closedAt?: Date | null;
  } = {};

  if (input.title !== undefined) updates.title = input.title.trim();
  if (input.notes !== undefined) updates.notes = input.notes?.trim() || null;
  if (input.importance !== undefined) updates.importance = input.importance;
  if (input.status !== undefined) {
    updates.status = input.status;
    const wasClosed = CLOSED.has(existing.status);
    if (!CLOSED.has(input.status)) {
      updates.closedAt = null;
      updates.closingNote = null;
    } else if (!wasClosed) {
      updates.closedAt = new Date();
      updates.closingNote = input.closingNote?.trim() || null;
    }
  }
  // A note given for an already-closed task replaces the old one.
  if (input.closingNote !== undefined && updates.closingNote === undefined) {
    const closed = CLOSED.has(input.status ?? existing.status);
    if (closed) updates.closingNote = input.closingNote?.trim() || null;
  }
  if (input.dueDate !== undefined)
    updates.dueDate = parseDueDate(input.dueDate);
  if (input.durationMinutes !== undefined) {
    updates.durationMinutes = input.durationMinutes;
  }
  if (input.tags !== undefined) {
    updates.tags = normalizeLabels(input.tags);
    await ensureLabels(tx, updates.tags);
  }
  if (input.meta !== undefined) {
    updates.meta = toPrismaMeta(normalizeMeta(input.meta));
  }

  const updated = await tx.taskItem.update({
    where: { id: input.id },
    data: updates,
    select: { id: true, updatedAt: true },
  });
  return { ...updated, listId: existing.listId };
}

export async function deleteTask(payload: z.infer<typeof deleteTaskInput>) {
  const input = deleteTaskInput.parse(payload);

  await prisma
    .$transaction(async (tx) => {
      const target = await tx.taskItem.findUnique({
        where: { id: input.id },
        select: {
          id: true,
          listId: true,
          parentTaskId: true,
          sortOrder: true,
        },
      });
      if (!target) throw new Error("Task not found");

      const [siblings, children] = await Promise.all([
        tx.taskItem.findMany({
          where: {
            listId: target.listId,
            parentTaskId: target.parentTaskId,
            id: { not: target.id },
          },
          select: { id: true, sortOrder: true },
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        }),
        tx.taskItem.findMany({
          where: {
            parentTaskId: target.id,
          },
          select: { id: true },
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        }),
      ]);

      const before = siblings.filter(
        (item) => item.sortOrder < target.sortOrder,
      );
      const after = siblings.filter(
        (item) => item.sortOrder >= target.sortOrder,
      );
      const mergedIds = [
        ...before.map((item) => item.id),
        ...children.map((item) => item.id),
        ...after.map((item) => item.id),
      ];

      for (const [index, id] of mergedIds.entries()) {
        await tx.taskItem.update({
          where: { id },
          data: {
            parentTaskId: target.parentTaskId,
            sortOrder: index,
          },
          select: { id: true },
        });
      }

      await tx.taskItem.delete({
        where: { id: target.id },
        select: { id: true },
      });
      return target.listId;
    })
    .then((listId) => publishAppChange("tasks", [listId]));

  return { ok: true };
}

export async function moveTask(payload: z.infer<typeof moveTaskInput>) {
  const input = moveTaskInput.parse(payload);
  const targetParentTaskId = input.targetParentTaskId?.trim() || null;

  const moving = await prisma.taskItem.findUnique({
    where: { id: input.taskId },
    select: { id: true, listId: true, parentTaskId: true, sortOrder: true },
  });
  if (!moving) throw new Error("Task not found");

  // Lists are internal now, so a task can move under a parent in another
  // list; it takes everything under it to that list.
  let targetListId = moving.listId;
  if (targetParentTaskId) {
    const targetParent = await prisma.taskItem.findUnique({
      where: { id: targetParentTaskId },
      select: { id: true, listId: true },
    });
    if (!targetParent) throw new Error("Invalid target parent");
    targetListId = targetParent.listId;
  }

  await assertNoCycle(moving.id, targetParentTaskId, targetListId);

  await prisma.$transaction(async (tx) => {
    if (targetListId !== moving.listId) {
      const subtree = [moving.id];
      for (let frontier = [moving.id]; frontier.length; ) {
        const kids = await tx.taskItem.findMany({
          where: { parentTaskId: { in: frontier } },
          select: { id: true },
        });
        frontier = kids.map((kid) => kid.id);
        subtree.push(...frontier);
      }
      await tx.taskItem.updateMany({
        where: { id: { in: subtree } },
        data: { listId: targetListId },
      });
    }
    const sameParent = moving.parentTaskId === targetParentTaskId;

    if (sameParent) {
      const siblings = await tx.taskItem.findMany({
        where: {
          listId: moving.listId,
          parentTaskId: moving.parentTaskId,
          id: { not: moving.id },
        },
        select: { id: true },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      });

      const orderedIds = siblings.map((item) => item.id);
      const adjustedTargetIndex =
        moving.sortOrder < input.targetIndex
          ? input.targetIndex - 1
          : input.targetIndex;
      const targetIndex = clampIndex(adjustedTargetIndex, orderedIds.length);
      orderedIds.splice(targetIndex, 0, moving.id);

      for (const [index, id] of orderedIds.entries()) {
        await tx.taskItem.update({
          where: { id },
          data: {
            parentTaskId: targetParentTaskId,
            sortOrder: index,
          },
          select: { id: true },
        });
      }
      return;
    }

    const sourceSiblings = await tx.taskItem.findMany({
      where: {
        listId: moving.listId,
        parentTaskId: moving.parentTaskId,
        id: { not: moving.id },
      },
      select: { id: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });

    for (const [index, item] of sourceSiblings.entries()) {
      await tx.taskItem.update({
        where: { id: item.id },
        data: { sortOrder: index },
        select: { id: true },
      });
    }

    const targetSiblings = await tx.taskItem.findMany({
      where: {
        listId: targetListId,
        parentTaskId: targetParentTaskId,
        id: { not: moving.id },
      },
      select: { id: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });

    const orderedIds = targetSiblings.map((item) => item.id);
    const targetIndex = clampIndex(input.targetIndex, orderedIds.length);
    orderedIds.splice(targetIndex, 0, moving.id);

    for (const [index, id] of orderedIds.entries()) {
      await tx.taskItem.update({
        where: { id },
        data: {
          parentTaskId: targetParentTaskId,
          sortOrder: index,
        },
        select: { id: true },
      });
    }
  });

  publishAppChange("tasks", [...new Set([moving.listId, targetListId])]);
  return { ok: true };
}

export const OPEN_STATUSES = ["waiting", "started", "deferred"] as const;

/** Today's day key where the user lives, for the Now order on the server. */
export const serverTodayKey = () => todayKeyAt();

export type TaskQuery = {
  status?: (typeof TASK_STATUSES)[number][];
  /** Shorthand for status waiting/started/deferred. Ignored when status is set. */
  openOnly?: boolean;
  dueBefore?: string;
  dueAfter?: string;
  tag?: string;
  sourceDocId?: string;
  /** Only tasks written as lines in notes. */
  inNotes?: boolean;
  /** Case-insensitive match on the title or notes. */
  text?: string;
  parentTaskId?: string | null;
  limit?: number;
  /** "list" (default): by list, then position. "now": the Now order. */
  sort?: "list" | "now";
};

const taskSelect = {
  id: true,
  listId: true,
  title: true,
  notes: true,
  importance: true,
  status: true,
  dueDate: true,
  durationMinutes: true,
  tags: true,
  meta: true,
  parentTaskId: true,
  sortOrder: true,
  sourceDocId: true,
  sourceBlockId: true,
  closingNote: true,
  closedAt: true,
  createdVia: true,
  createdAt: true,
  updatedAt: true,
  sourceDoc: { select: { title: true } },
} as const;

export type TaskRow = Prisma.TaskItemGetPayload<{ select: typeof taskSelect }>;

/**
 * Tasks across lists, filtered, ordered by list then position, or in the Now
 * order (sortNow, the same function the Tasks page uses) before the limit.
 */
export async function queryTasks(query: TaskQuery): Promise<TaskRow[]> {
  const dueBefore = query.dueBefore ? parseDueDate(query.dueBefore) : null;
  const dueAfter = query.dueAfter ? parseDueDate(query.dueAfter) : null;
  const statuses = query.status?.length
    ? query.status
    : query.openOnly
      ? [...OPEN_STATUSES]
      : undefined;
  const limit = Math.max(1, Math.min(query.limit ?? 100, 500));
  const rows = await prisma.taskItem.findMany({
    where: {
      ...(statuses ? { status: { in: statuses } } : {}),
      ...(dueBefore || dueAfter
        ? {
            dueDate: {
              ...(dueBefore ? { lte: dueBefore } : {}),
              ...(dueAfter ? { gte: dueAfter } : {}),
            },
          }
        : {}),
      ...(query.tag
        ? { tags: { has: labelSlug(query.tag) } }
        : {}),
      ...(query.sourceDocId
        ? { sourceDocId: query.sourceDocId }
        : query.inNotes
          ? { sourceDocId: { not: null } }
          : {}),
      ...(query.text?.trim()
        ? {
            OR: [
              {
                title: {
                  contains: query.text.trim(),
                  mode: "insensitive" as const,
                },
              },
              {
                notes: {
                  contains: query.text.trim(),
                  mode: "insensitive" as const,
                },
              },
            ],
          }
        : {}),
      ...(query.parentTaskId !== undefined
        ? { parentTaskId: query.parentTaskId }
        : {}),
    },
    select: taskSelect,
    orderBy: [
      { list: { sortOrder: "asc" } },
      { parentTaskId: "asc" },
      { sortOrder: "asc" },
      { createdAt: "asc" },
    ],
    // The Now order needs every match before it can cut to the limit.
    ...(query.sort === "now" ? {} : { take: limit }),
  });
  if (query.sort !== "now") return rows;
  return sortNow(rows, serverTodayKey()).slice(0, limit);
}

export async function getTasks(ids: string[]): Promise<TaskRow[]> {
  return prisma.taskItem.findMany({
    where: { id: { in: ids } },
    select: taskSelect,
  });
}

import { query } from "@solidjs/router";
import { pathwaysForTasks } from "~/server/pathways/pathway-tasks";
import { prisma } from "~/server/db";
import { listLabels } from "~/server/tasks/label-store";
import type { TaskLabel } from "./task-labels";
import type { TaskItem, TaskListItem } from "./tasks.types";

const toDateOnlyIso = (value: Date | null): string | null => {
  if (!value) return null;
  return value.toISOString().slice(0, 10);
};

const mapTaskList = (row: {
  id: string;
  name: string;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
  _count: { tasks: number };
}): TaskListItem => ({
  id: row.id,
  name: row.name,
  sortOrder: row.sortOrder,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  taskCount: row._count.tasks,
});

const mapTaskItem = (row: {
  id: string;
  listId: string;
  title: string;
  notes: string | null;
  importance: TaskItem["importance"];
  status: string;
  dueDate: Date | null;
  durationMinutes: number | null;
  tags: string[];
  meta: unknown;
  parentTaskId: string | null;
  sortOrder: number;
  sourceDocId?: string | null;
  sourceBlockId?: string | null;
  closingNote?: string | null;
  closedAt?: Date | null;
  sourceDoc?: { title: string } | null;
  createdVia: TaskItem["createdVia"];
  createdAt: Date;
  updatedAt: Date;
}): TaskItem => ({
  id: row.id,
  listId: row.listId,
  title: row.title,
  notes: row.notes,
  importance: row.importance,
  status: row.status as TaskItem["status"],
  dueDate: toDateOnlyIso(row.dueDate),
  durationMinutes: row.durationMinutes,
  tags: row.tags,
  meta:
    row.meta && typeof row.meta === "object" && !Array.isArray(row.meta)
      ? (row.meta as Record<string, string>)
      : null,
  parentTaskId: row.parentTaskId,
  sortOrder: row.sortOrder,
  closingNote: row.closingNote ?? null,
  closedAt: row.closedAt?.toISOString() ?? null,
  source:
    row.sourceDocId && row.sourceDoc
      ? {
          docId: row.sourceDocId,
          blockId: row.sourceBlockId ?? null,
          title: row.sourceDoc.title,
        }
      : null,
  createdVia: row.createdVia,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/** A link can target any task, even one closed before the list's cutoff. */
export const fetchTask = query(async (id: string): Promise<TaskItem | null> => {
  "use server";
  const row = await prisma.taskItem.findUnique({
    where: { id },
    include: {
      sourceDoc: { select: { title: true } },
      parentTask: { select: { id: true, title: true } },
    },
  });
  return row ? { ...mapTaskItem(row), parentTask: row.parentTask } : null;
}, "task-detail");

/** The label list, in the user's order. */
export const fetchTaskLabels = query(
  async (_input?: { refresh?: number }): Promise<TaskLabel[]> => {
    "use server";
    return listLabels();
  },
  "task-labels",
);

/** Lists remain only as where a pathway exports its tasks. */
export const fetchTaskLists = query(
  async (_input?: { refresh?: number }): Promise<TaskListItem[]> => {
    "use server";
    const rows = await prisma.taskList.findMany({
      include: {
        _count: {
          select: {
            // The rail shows open work, so finished tasks are not counted.
            tasks: {
              where: { status: { in: ["waiting", "started", "deferred"] } },
            },
          },
        },
      },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });

    return rows.map(mapTaskList);
  },
  "task-lists",
);

const OPEN = ["waiting", "started", "deferred"] as const;

/**
 * Every open task, plus the closed subtasks of open tasks so their progress
 * counts stay true, and with `closed` the tasks closed in the last 14 days.
 * The page orders them with sortNow.
 */
export const fetchTaskTree = query(
  async (input?: {
    refresh?: number;
    /** Also tasks closed in the last 14 days. */
    closed?: boolean;
  }): Promise<TaskItem[]> => {
    "use server";
    const rows = await prisma.taskItem.findMany({
      where: {
        OR: [
          { status: { in: [...OPEN] } },
          { parentTask: { status: { in: [...OPEN] } } },
          ...(input?.closed
            ? [
                {
                  status: { in: ["complete", "cancelled"] as ("complete" | "cancelled")[] },
                  closedAt: { gte: new Date(Date.now() - 14 * 86_400_000) },
                },
              ]
            : []),
        ],
      },
      include: { sourceDoc: { select: { title: true } } },
      orderBy: [
        { parentTaskId: "asc" },
        { sortOrder: "asc" },
        { createdAt: "asc" },
      ],
    });

    const links = await pathwaysForTasks(rows.map((r) => r.id));
    return rows.map((r) => ({ ...mapTaskItem(r), pathways: links[r.id] }));
  },
  "task-tree",
);

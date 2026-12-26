import type { TaskImportance } from "./rank-now";
import type { TaskCreatedVia } from "./task-labels";

export const taskPath = (id: string) => `/tasks/${encodeURIComponent(id)}`;

export const TASK_STATUSES = [
  "waiting",
  "started",
  "deferred",
  "complete",
  "cancelled",
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export type { TaskImportance };

/** A list now only names where a pathway exports its tasks. */
export type TaskListItem = {
  id: string;
  name: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  /** Open (not complete/cancelled) tasks. */
  taskCount: number;
};

export type TaskItem = {
  id: string;
  listId: string;
  title: string;
  /** Long text kept off the row: shown in the hover card and the sheet. */
  notes: string | null;
  importance: TaskImportance;
  status: TaskStatus;
  dueDate: string | null;
  durationMinutes: number | null;
  tags: string[];
  meta: Record<string, string> | null;
  parentTaskId: string | null;
  /** A linked task can have a parent outside the current list. */
  parentTask?: { id: string; title: string } | null;
  sortOrder: number;
  /** Why it was closed, and when (ISO), for complete or cancelled tasks. */
  closingNote?: string | null;
  closedAt?: string | null;
  /** Note block this task was written in, when it lives inline in a note. */
  source?: { docId: string; blockId: string | null; title: string } | null;
  /** Pathways this task was exported from. */
  pathways?: { id: string; title: string }[];
  /** Who filed it; null on old tasks no event marks as an agent's. */
  createdVia: TaskCreatedVia | null;
  createdAt: string;
  updatedAt: string;
};

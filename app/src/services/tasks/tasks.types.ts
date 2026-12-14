import type { TaskImportance } from "./rank-now";

export const TASK_STATUSES = [
  "waiting",
  "started",
  "deferred",
  "complete",
  "cancelled",
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export type { TaskImportance };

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
  /** Name of the task's list, for rows shown outside their list. */
  listName?: string;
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
  sortOrder: number;
  /** Why it was closed, and when (ISO), for complete or cancelled tasks. */
  closingNote?: string | null;
  closedAt?: string | null;
  /** Note block this task was written in, when it lives inline in a note. */
  source?: { docId: string; blockId: string | null; title: string } | null;
  /** Pathways this task was exported from. */
  pathways?: { id: string; title: string }[];
  createdAt: string;
  updatedAt: string;
};

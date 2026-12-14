// Labels and sources for tasks, shared by the page, the store and MCP.
// A task keeps its label names in `tags`; the TaskLabel table is the list
// the user controls.

export type TaskLabel = {
  id: string;
  name: string;
  /** One line that tells an agent when to use the label. */
  meaning: string;
  sortOrder: number;
};

/**
 * The kebab-case form of a label name ("Quick Win" -> "quick-win"). The
 * seed in the task_labels migration uses the same rule in SQL.
 */
export const labelSlug = (raw: string) =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** Label names in their first order, kebab-case, without repeats or blanks. */
export const normalizeLabels = (names: string[] | undefined): string[] => [
  ...new Set((names ?? []).map(labelSlug).filter(Boolean)),
];

export type TaskCreatedVia = "mcp" | "ui";
export type TaskSource = "note" | "agent" | "you" | "unknown";

export const TASK_SOURCE_NAMES: Record<TaskSource, string> = {
  note: "From notes",
  agent: "From agents",
  you: "From you",
  unknown: "Unknown source",
};

/**
 * Where a task came from: a note when it was written in one, otherwise who
 * filed it. Tasks from before `createdVia` existed may be unknown.
 */
export const taskSource = (task: {
  sourceDocId?: string | null;
  createdVia?: TaskCreatedVia | null;
}): TaskSource =>
  task.sourceDocId
    ? "note"
    : task.createdVia === "mcp"
      ? "agent"
      : task.createdVia === "ui"
        ? "you"
        : "unknown";

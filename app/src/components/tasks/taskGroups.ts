import { isNow } from "~/services/tasks/rank-now";
import {
  TASK_SOURCE_NAMES,
  taskSource,
  type TaskSource,
} from "~/services/tasks/task-labels";
import type { TaskItem } from "~/services/tasks/tasks.service";

export const TASK_GROUP_BYS = ["when", "label", "source"] as const;
export type TaskGroupBy = (typeof TASK_GROUP_BYS)[number];

export type TaskGroup = {
  key: string;
  title: string;
  ids: string[];
  /** Shown when the group has no tasks; groups without it hide when empty. */
  empty?: string;
};

const SOURCE_ORDER: TaskSource[] = ["agent", "you", "note", "unknown"];

/**
 * Splits tasks already in the Now order into the page's sections, keeping
 * that order inside each. By label, a task sits under the first of its
 * labels in the user's label order, so it shows once.
 */
export const groupTasks = (
  sorted: TaskItem[],
  by: TaskGroupBy,
  labelOrder: string[],
  todayKey: string,
): TaskGroup[] => {
  if (by === "when") {
    const now = sorted.filter((task) => isNow(task, todayKey));
    const later = sorted.filter((task) => !isNow(task, todayKey));
    return [
      {
        key: "now",
        title: "Now",
        ids: now.map((task) => task.id),
        empty: "Nothing urgent, overdue, due today, or high.",
      },
      { key: "later", title: "Later", ids: later.map((task) => task.id) },
    ];
  }

  const keyOf =
    by === "source"
      ? (task: TaskItem) =>
          taskSource({
            sourceDocId: task.source?.docId,
            createdVia: task.createdVia,
          })
      : (task: TaskItem) => {
          const rank = (name: string) => {
            const index = labelOrder.indexOf(name);
            return index < 0 ? labelOrder.length : index;
          };
          const [first] = [...task.tags].sort(
            (a, b) => rank(a) - rank(b) || a.localeCompare(b),
          );
          return first ?? "";
        };
  const buckets = new Map<string, string[]>();
  for (const task of sorted) {
    const key = keyOf(task);
    buckets.set(key, [...(buckets.get(key) ?? []), task.id]);
  }

  const order =
    by === "source"
      ? SOURCE_ORDER
      : [
          ...labelOrder,
          ...[...buckets.keys()]
            .filter((key) => key && !labelOrder.includes(key))
            .sort(),
          "",
        ];
  return order
    .filter((key) => buckets.has(key))
    .map((key) => ({
      key: `${by}-${key || "none"}`,
      title:
        by === "source"
          ? TASK_SOURCE_NAMES[key as TaskSource]
          : key
            ? `#${key}`
            : "No label",
      ids: buckets.get(key)!,
    }));
};

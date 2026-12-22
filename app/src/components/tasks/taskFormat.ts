import type { TaskItem, TaskStatus } from "~/services/tasks/tasks.service";

type DueTone = "overdue" | "today" | "soon" | "later" | "done";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export const isDoneStatus = (status: TaskStatus) =>
  status === "complete" || status === "cancelled";

// Task meta is written by agents, so only these schemes become links.
const LINK_VALUE = /^(https?:\/\/|mailto:|message:)\S+$/i;

/**
 * The Mail link for an RFC 822 Message-ID: `message://%3C<id>%3E`, with the
 * angle brackets and `@` encoded. Text outside the brackets (a pasted header
 * line) is dropped. Null when no usable id remains.
 */
export const messageLink = (messageId: string | null | undefined) => {
  const raw = (messageId ?? "").trim();
  const inner = /<([^<>]*)>/.exec(raw)?.[1] ?? raw;
  const id = inner.trim();
  if (!id || /\s/.test(id)) return null;
  return `message://%3C${encodeURIComponent(id)}%3E`;
};

/**
 * The links in a task's meta, labelled from their keys. A `message_id` becomes
 * a "mail" chip that opens the message in Mail; any Gmail URL stays beside it.
 */
export const taskLinks = (meta: TaskItem["meta"]) => {
  const links = Object.entries(meta ?? {}).flatMap(([key, value]) => {
    const href = String(value).trim();
    if (!LINK_VALUE.test(href)) return [];
    const label = key.replace(/_(url|link)$/i, "").replace(/[_-]+/g, " ");
    return [{ key, href, label: label || key }];
  });
  const mail = messageLink(meta?.message_id);
  return mail
    ? [{ key: "message_id", href: mail, label: "mail" }, ...links]
    : links;
};

const keyToUtc = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};

export const addDaysToKey = (key: string, days: number) => {
  const date = new Date(keyToUtc(key) + days * DAY_MS);
  return date.toISOString().slice(0, 10);
};

const daysBetweenKeys = (fromKey: string, toKey: string) =>
  Math.round((keyToUtc(toKey) - keyToUtc(fromKey)) / DAY_MS);

export const weekdayOfKey = (key: string) =>
  new Date(keyToUtc(key)).getUTCDay();

export const formatDue = (
  dueKey: string,
  todayKey: string,
  done = false,
): { label: string; tone: DueTone; absolute: string } => {
  const diff = daysBetweenKeys(todayKey, dueKey);
  const date = new Date(keyToUtc(dueKey));
  const sameYear = dueKey.slice(0, 4) === todayKey.slice(0, 4);
  const absolute = `${WEEKDAYS[date.getUTCDay()]}, ${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}${
    sameYear ? "" : `, ${date.getUTCFullYear()}`
  }`;

  // A nearby date reads right without its year, even across New Year.
  const day = `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}${
    sameYear || Math.abs(diff) < 180 ? "" : `, ${date.getUTCFullYear()}`
  }`;
  let label: string;
  if (diff === 0) label = "Today";
  else if (diff === 1) label = "Tomorrow";
  else if (diff === -1) label = "Yesterday";
  else if (diff < 0) label = `${-diff}d overdue`;
  else if (diff < 7) label = WEEKDAYS[date.getUTCDay()];
  else label = day;

  if (done && diff < 0) label = diff === -1 ? "Yesterday" : day;

  const tone: DueTone = done
    ? "done"
    : diff < 0
      ? "overdue"
      : diff === 0
        ? "today"
        : diff < 7
          ? "soon"
          : "later";

  return { label, tone, absolute };
};

export type DueFilter = "overdue" | "today";

/** Whether an open task belongs to the overdue or due-today filter. */
export const matchesDueFilter = (
  task: TaskItem,
  filter: DueFilter,
  todayKey: string,
) => {
  if (isDoneStatus(task.status) || !task.dueDate) return false;
  const diff = daysBetweenKeys(todayKey, task.dueDate);
  return filter === "overdue" ? diff < 0 : diff === 0;
};

export const formatDuration = (minutes: number) => {
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
};

export type ListSummary = {
  open: number;
  done: number;
  overdue: number;
  dueToday: number;
  plannedMinutes: number;
};

export const summarizeTasks = (
  tasks: TaskItem[],
  todayKey: string,
): ListSummary => {
  const summary: ListSummary = {
    open: 0,
    done: 0,
    overdue: 0,
    dueToday: 0,
    plannedMinutes: 0,
  };
  for (const task of tasks) {
    if (isDoneStatus(task.status)) {
      summary.done += 1;
      continue;
    }
    summary.open += 1;
    summary.plannedMinutes += task.durationMinutes ?? 0;
    if (!task.dueDate) continue;
    const diff = daysBetweenKeys(todayKey, task.dueDate);
    if (diff < 0) summary.overdue += 1;
    else if (diff === 0) summary.dueToday += 1;
  }
  return summary;
};

type EditableFields = Pick<
  TaskItem,
  | "title"
  | "notes"
  | "importance"
  | "status"
  | "dueDate"
  | "durationMinutes"
  | "tags"
  | "meta"
>;

const sameMeta = (a: TaskItem["meta"], b: TaskItem["meta"]) =>
  JSON.stringify(Object.entries(a ?? {}).sort()) ===
  JSON.stringify(Object.entries(b ?? {}).sort());

/**
 * The fields a form changed from the task as it was when the form opened.
 * Saving only these keeps what another writer (an agent, another tab)
 * changed in the other fields meanwhile.
 */
export const changedTaskFields = (
  opened: EditableFields,
  form: EditableFields,
): Partial<EditableFields> => {
  const changed: Partial<EditableFields> = {};
  if (form.title !== opened.title) changed.title = form.title;
  if ((form.notes ?? "") !== (opened.notes ?? "")) changed.notes = form.notes;
  if (form.importance !== opened.importance)
    changed.importance = form.importance;
  if (form.status !== opened.status) changed.status = form.status;
  if (form.dueDate !== opened.dueDate) changed.dueDate = form.dueDate;
  if (form.durationMinutes !== opened.durationMinutes)
    changed.durationMinutes = form.durationMinutes;
  if (form.tags.join("\n") !== opened.tags.join("\n")) changed.tags = form.tags;
  if (!sameMeta(form.meta, opened.meta)) changed.meta = form.meta;
  return changed;
};

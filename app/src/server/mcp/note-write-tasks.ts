import { prisma } from "~/server/db";
import { taskAppUrl, type ConnectorContext } from "./shared";
import type { NoteDoc, NoteNode } from "~/lib/note-content/types";

// What a note write did to the Inbox. A task block (`{{task:id}} text`) is a
// real task, so the write's answer lists them with what was stored (a due
// day, no time). A `- [ ]` line is a plain checkbox; when a write adds some,
// the answer says how to make a real task instead.

/** One write adding more new tasks than this gets a notice. */
export const MANY_NEW_TASKS = 3;
const MAX_LISTED = 50;

export type NoteTaskLine = {
  id: string;
  appUrl: string;
  title: string;
  status: string;
  /** The day it is due; tasks store no time of day. */
  dueDate: string | null;
  /** True when this write created the task. */
  created: boolean;
};

export type NoteTaskReport = {
  tasks?: NoteTaskLine[];
  notice?: string;
};

export function taskIdsIn(doc: NoteDoc | null): string[] {
  const ids: string[] = [];
  const visit = (node: NoteNode) => {
    if (node.type === "taskRef" && node.attrs?.taskId)
      ids.push(String(node.attrs.taskId));
    node.content?.forEach(visit);
  };
  if (doc) visit(doc);
  return ids;
}

function checkboxIdsIn(doc: NoteDoc | null): string[] {
  return (doc?.content ?? []).flatMap((node) =>
    node.type === "checkItem" ? [String(node.attrs?.id ?? "")] : [],
  );
}

/** The tasks behind these ids, in this order, without missing ones. */
export async function noteTasks(ctx: ConnectorContext, ids: string[]) {
  const rows = await prisma.taskItem.findMany({
    where: { id: { in: ids.slice(0, MAX_LISTED) } },
    select: { id: true, title: true, status: true, dueDate: true },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.slice(0, MAX_LISTED).flatMap((id) => {
    const row = byId.get(id);
    if (!row) return [];
    return [
      {
        id,
        appUrl: taskAppUrl(ctx, id),
        title: row.title,
        status: row.status,
        dueDate: row.dueDate ? row.dueDate.toISOString().slice(0, 10) : null,
      },
    ];
  });
}

const checkboxNotice = (count: number) =>
  `This write has ${count} new checkbox line${count === 1 ? "" : "s"} ("- [ ]"). A checkbox is not a task and is not in Tasks. To track one as a task, call tasks_create with noteId: it adds a task block to the end of the note; move its {{task:id}} line with notes_edit_blocks if it belongs elsewhere.`;

/** The note's task blocks after a write, in note order, plus any notices. */
export async function reportNoteTasks(
  ctx: ConnectorContext,
  previous: NoteDoc | null,
  next: NoteDoc,
): Promise<NoteTaskReport> {
  const notices: string[] = [];
  const hadBox = new Set(checkboxIdsIn(previous));
  const newBoxes = checkboxIdsIn(next).filter((id) => !hadBox.has(id)).length;
  if (newBoxes) notices.push(checkboxNotice(newBoxes));
  const ids = taskIdsIn(next);
  const before = new Set(taskIdsIn(previous));
  const tasks = ids.length
    ? (await noteTasks(ctx, ids)).map((task) => ({
        ...task,
        created: !before.has(task.id),
      }))
    : [];
  const created = ids.filter((id) => !before.has(id)).length;
  if (created > MANY_NEW_TASKS) {
    notices.unshift(
      `This write added ${created} tasks to the Inbox. If they are steps of one job, keep one task for the job, write the steps as a numbered list (notes_edit_blocks), and cancel the extra tasks with tasks_update. Set a due day with tasks_update using the ids above.`,
    );
  }
  return {
    ...(tasks.length ? { tasks } : {}),
    ...(notices.length ? { notice: notices.join(" ") } : {}),
  };
}

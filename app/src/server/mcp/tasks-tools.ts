import { z } from "zod";
import { prisma } from "~/server/db";
import { logActionEvent } from "~/server/events/action-events";
import { ensureInboxList, INBOX_LIST_NAME } from "~/server/notes/inline-tasks";
import * as store from "~/server/tasks/task-store";
import {
  TASK_IMPORTANCES,
  type TaskImportance,
} from "~/services/tasks/rank-now";
import { TASK_STATUSES } from "~/services/tasks/tasks.types";
import {
  agentContext,
  appLink,
  ConnectorError,
  dayArg,
  limitArg,
  noteAppUrl,
  nothingWritten,
  resolveByIdOrName,
  type ConnectorContext,
} from "./shared";
import type { ToolRegistrar } from "./tool-registry";
import { appendToNote } from "./notes-write";

// Task lists and tasks over the connector, through the same store the Tasks
// page uses. Agents can create, update, and move any task, including the
// text of a task block in a note the user wrote. Deleting stays with the
// user; agents mark work cancelled instead.

export const TASK_INSTRUCTIONS =
  "Tasks live in lists; a task can also sit in a note as a task block ({{task:id}} line). tasks_query finds work (open tasks by default; inNotes for tasks in notes; sort \"now\" gives the order the user sees), tasks_create adds it (with noteId, also to the end of that note; a - [ ] line in a note is only a checkbox, not a task), tasks_update changes status, title, notes, importance, dates, and tags (cancel instead of deleting), and tasks_move re-parents or files a task in another list. A task has a short title (at most 100 characters, aim for 60, read on a phone in two lines) and optional notes for context, steps, and links. importance is normal unless the user would act on it today: high for this week's must-dos, urgent only for today; at most 3 open urgent and 10 open high tasks. dueDate is a day with no time and no reminder: tell the user 'due October 23', never a time of day. When you close a task, say why in closingNote. For a task filed from an email, store the email's RFC 822 Message-ID header (without the angle brackets) in meta as message_id when you can read it, and the Gmail link as gmail_url; the task row then opens the message in Mail on a phone or Mac.";

/** Longest title an agent may write; the rest belongs in notes. */
export const TITLE_MAX = 100;
/** Most open tasks at each raised importance that agents may set. Provisional. */
export const IMPORTANCE_CAPS = { urgent: 3, high: 10 } as const;

const TITLE_EXAMPLE = JSON.stringify({
  title: "Check with Anne before paying the Epworth invoice",
  notes:
    "If neither of us has paid, agree who pays, confirm the balance, and check that ACH will not also draft it.",
});

const titleProblem = (title: string | undefined, label: string) =>
  title !== undefined && title.trim().length > TITLE_MAX
    ? `${label}title is ${title.trim().length} characters; the limit is ${TITLE_MAX}. Keep the title short and put the rest in notes, for example ${TITLE_EXAMPLE}`
    : null;

type CapState = { importance: TaskImportance; status: string };
type CapChange = {
  id?: string;
  title?: string;
  before: CapState | null;
  after: CapState;
};

const OPEN = new Set<string>(store.OPEN_STATUSES);

/**
 * A write guard: refuses a write that would leave more open urgent or high
 * tasks than the caps allow. It judges each task's importance and status
 * after the whole write, so a batch can lower one task and raise another,
 * and reopening a closed urgent task counts. A write that raises nothing at
 * a level is never refused for it. An advisory lock keeps two writes from
 * both taking the last slot; it holds until the write commits.
 */
export const importanceCapGuard =
  (
    updates: { id: string; importance?: TaskImportance; status?: string }[],
    created?: { importance?: TaskImportance; status?: string },
  ): store.WriteGuard =>
  async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('visual-notes:task-importance-caps'))`;
    // A later update to the same task wins, as it does when the batch runs.
    const merged = new Map<
      string,
      { importance?: TaskImportance; status?: string }
    >();
    for (const { id, ...fields } of updates) {
      const next = { ...merged.get(id) };
      if (fields.importance) next.importance = fields.importance;
      if (fields.status) next.status = fields.status;
      merged.set(id, next);
    }
    const ids = [...merged.keys()];
    const rows = ids.length
      ? await tx.taskItem.findMany({
          where: { id: { in: ids } },
          select: { id: true, title: true, importance: true, status: true },
        })
      : [];
    const changes: CapChange[] = rows.map((row) => {
      const fields = merged.get(row.id)!;
      return {
        id: row.id,
        title: row.title,
        before: row,
        after: {
          importance: fields.importance ?? row.importance,
          status: fields.status ?? row.status,
        },
      };
    });
    if (created)
      changes.push({
        before: null,
        after: {
          importance: created.importance ?? "normal",
          status: created.status ?? "waiting",
        },
      });

    const problems: string[] = [];
    for (const level of ["urgent", "high"] as const) {
      const at = (state: CapState | null) =>
        !!state && state.importance === level && OPEN.has(state.status);
      if (!changes.some((c) => at(c.after) && !at(c.before))) continue;
      const others = await tx.taskItem.findMany({
        where: {
          importance: level,
          status: { in: [...store.OPEN_STATUSES] },
          ...(ids.length ? { id: { notIn: ids } } : {}),
        },
        select: { id: true, title: true },
        orderBy: { createdAt: "asc" },
      });
      const cap = IMPORTANCE_CAPS[level];
      const after = changes.filter((c) => at(c.after)).length;
      if (others.length + after <= cap) continue;
      // Name every task open at this level now, including one being lowered.
      const open = [...others, ...changes.filter((c) => at(c.before))];
      const named = open.map((t) => `"${t.title}" (${t.id})`).join(", ");
      problems.push(
        `at most ${cap} open ${level} tasks are allowed, and ${open.length} are open: ${named}. Lower one of them with tasks_update, or use a lower importance.`,
      );
    }
    if (problems.length)
      throw new ConnectorError("invalid", nothingWritten(problems));
  };

const statusArg = z.enum(TASK_STATUSES);
const listArg = z
  .string()
  .min(1)
  .describe("List id or exact name (case-insensitive)");
const metaArg = z.record(z.string().max(128), z.string().max(4000));
const durationArg = z.number().int().min(1).max(43_200);
const titleArg = z
  .string()
  .min(1)
  .max(4000)
  .describe(
    `Short title, at most ${TITLE_MAX} characters (aim for 60); longer text goes in notes`,
  );
const notesArg = z
  .string()
  .max(20_000)
  .describe("Context, steps, and links, shown off the row");
const importanceArg = z
  .enum(TASK_IMPORTANCES)
  .describe(
    "normal (default); high = must do this week (at most 10 open); urgent = today (at most 3 open)",
  );

const taskView = (ctx: ConnectorContext, task: store.TaskRow) => ({
  id: task.id,
  listId: task.listId,
  list: task.list.name,
  title: task.title,
  notes: task.notes,
  importance: task.importance,
  status: task.status,
  dueDate: task.dueDate ? task.dueDate.toISOString().slice(0, 10) : null,
  durationMinutes: task.durationMinutes,
  tags: task.tags,
  meta: task.meta,
  closingNote: task.closingNote,
  parentTaskId: task.parentTaskId,
  note: task.sourceDocId
    ? {
        id: task.sourceDocId,
        title: task.sourceDoc?.title ?? null,
        blockId: task.sourceBlockId,
        appUrl: noteAppUrl(ctx, task.sourceDocId),
      }
    : null,
});

async function resolveList(
  ref: string | undefined,
): Promise<{ id: string; name: string }> {
  if (!ref?.trim()) {
    const id = await ensureInboxList();
    return { id, name: INBOX_LIST_NAME };
  }
  const select = { id: true, name: true } as const;
  return resolveByIdOrName(ref, {
    kind: "task list",
    byId: (id) => prisma.taskList.findUnique({ where: { id }, select }),
    byName: (name) =>
      prisma.taskList.findMany({
        where: { name: { equals: name, mode: "insensitive" } },
        select,
      }),
    listTool: "tasks_list_lists or tasks_create_list",
  });
}

export function registerTaskTools(tools: ToolRegistrar): void {
  const { ctx } = tools;
  const log = (
    eventType: string,
    entityId: string,
    payload: Record<string, string | number | boolean | null | string[]>,
  ) =>
    logActionEvent({
      eventType,
      entityType: eventType.startsWith("task_list") ? "task_list" : "task",
      entityId,
      payload,
      context: agentContext(ctx),
    });
  const view = (task: store.TaskRow) => taskView(ctx, task);
  const reload = async (id: string) => view((await store.getTasks([id]))[0]!);

  tools.read(
    "tasks_list_lists",
    {
      title: "List task lists",
      description:
        "Task lists in the order the user keeps them, with open and total counts.",
    },
    async () => ({
      lists: await store.listTaskListsWithCounts(),
      appUrl: appLink(ctx, "/tasks"),
    }),
  );

  tools.read(
    "tasks_query",
    {
      title: "Query tasks",
      description:
        'Tasks across lists, filtered. Defaults to open tasks (waiting/started/deferred); pass status to see others. sort "now" returns the order of the Tasks page: urgent, overdue, due today, high, due in 7 days, then the rest by due date and age (closed tasks last). Each task names the note it was written in, if any.',
      input: {
        list: listArg.optional(),
        status: z.array(statusArg).optional(),
        dueBefore: dayArg.optional().describe("Due on or before this day"),
        dueAfter: dayArg.optional().describe("Due on or after this day"),
        tag: z.string().optional(),
        noteId: z
          .string()
          .optional()
          .describe("Only tasks written as lines in this note"),
        inNotes: z
          .boolean()
          .optional()
          .describe("Only tasks written as lines in any note"),
        text: z.string().optional().describe("Words in the title or notes"),
        topLevelOnly: z.boolean().optional(),
        sort: z
          .enum(["list", "now"])
          .optional()
          .describe("list (default): by list and position; now: the Now order"),
        limit: limitArg(500, 100),
      },
    },
    async (args) => {
      const list = args.list ? await resolveList(args.list) : null;
      const rows = await store.queryTasks({
        listId: list?.id,
        status: args.status,
        openOnly: !args.status?.length,
        dueBefore: args.dueBefore,
        dueAfter: args.dueAfter,
        tag: args.tag,
        sourceDocId: args.noteId,
        inNotes: args.inNotes,
        text: args.text,
        parentTaskId: args.topLevelOnly ? null : undefined,
        limit: args.limit,
        sort: args.sort,
      });
      return { tasks: rows.map(view) };
    },
  );

  tools.write(
    "tasks_create",
    {
      title: "Create task",
      description:
        "Add a task to a list (Inbox when list is omitted), optionally under a parent task. Give a short title and put detail in notes; a title over 100 characters is refused. For a task that belongs in a note, pass noteId: the task is also added to the end of that note as a task block. A `- [ ]` line in a note is a plain checkbox, not a task.",
      input: {
        title: titleArg,
        notes: notesArg.optional(),
        importance: importanceArg.optional(),
        list: listArg.optional(),
        parentTaskId: z.string().optional(),
        status: statusArg.optional(),
        dueDate: dayArg
          .optional()
          .describe("Day it is due; tasks store no time"),
        durationMinutes: durationArg.optional(),
        tags: z.array(z.string().max(80)).optional(),
        meta: metaArg.optional(),
        noteId: z
          .string()
          .optional()
          .describe(
            "Also add the task to the end of this note as a task block ({{task:id}} line)",
          ),
      },
    },
    async ({ list, noteId, ...input }) => {
      const long = titleProblem(input.title, "");
      if (long) throw new ConnectorError("invalid", nothingWritten([long]));
      if (
        noteId &&
        !(await prisma.doc.findUnique({ where: { id: noteId }, select: { id: true } }))
      ) {
        throw new ConnectorError("not_found", `No note with id ${noteId}`);
      }
      const target = await resolveList(list);
      const created = await store.createTask(
        { ...input, listId: target.id },
        importanceCapGuard([], input),
      );
      await log("task.created", created.id, {
        title: input.title,
        list: target.name,
        ...(input.importance ? { importance: input.importance } : {}),
      });
      if (noteId) {
        await appendToNote(ctx, { id: noteId, markdown: `{{task:${created.id}}}` });
      }
      return reload(created.id);
    },
  );

  tools.write(
    "tasks_update",
    {
      title: "Update tasks",
      description:
        "Change status, title, notes, importance, due date, duration, tags, or meta on up to 50 tasks. When you set status complete or cancelled, pass closingNote (one or two sentences on why); the user sees it in Activity and can reopen the task. Fields you leave out stay as they are; pass null to clear notes, dueDate, durationMinutes, or meta.",
      input: {
        updates: z
          .array(
            z.object({
              id: z.string().min(1),
              status: statusArg.optional(),
              title: titleArg.optional(),
              notes: notesArg.nullable().optional(),
              importance: importanceArg.optional(),
              dueDate: dayArg
                .nullable()
                .optional()
                .describe("Day it is due; tasks store no time"),
              durationMinutes: durationArg.nullable().optional(),
              tags: z.array(z.string().max(80)).optional(),
              meta: metaArg.nullable().optional(),
              closingNote: z
                .string()
                .max(2000)
                .optional()
                .describe(
                  "With status complete or cancelled: one or two sentences on why it is closed, shown in Activity next to a Reopen button",
                ),
            }),
          )
          .min(1)
          .max(50),
      },
      idempotent: true,
    },
    async ({ updates }) => {
      const ids = updates.map((u) => u.id);
      const rows = new Map(
        (await store.getTasks(ids)).map((row) => [row.id, row]),
      );
      const problems: string[] = [];
      for (const update of updates) {
        const row = rows.get(update.id);
        if (!row) problems.push(`no task "${update.id}"`);
        const long = titleProblem(update.title, `task "${update.id}": `);
        if (long) problems.push(long);
      }
      if (problems.length)
        throw new ConnectorError("invalid", nothingWritten(problems));
      await store.updateTasks(updates, importanceCapGuard(updates));
      for (const update of updates) {
        await log("task.updated", update.id, {
          title: update.title ?? rows.get(update.id)!.title,
          fieldsChanged: Object.keys(update).filter((key) => key !== "id"),
          ...(update.status ? { status: update.status } : {}),
          ...(update.closingNote ? { closingNote: update.closingNote } : {}),
        });
      }
      return { tasks: (await store.getTasks(ids)).map(view) };
    },
  );

  tools.write(
    "tasks_move",
    {
      title: "Move task",
      description:
        "Move a task (and everything under it) to another list, or within its list under a new parent at a position. Pass list to change lists; otherwise parentTaskId (null = top level) and index.",
      input: {
        id: z.string().min(1),
        list: listArg.optional(),
        parentTaskId: z.string().nullable().optional(),
        index: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Position among the new siblings; defaults to the end"),
      },
    },
    async ({ id, list, parentTaskId, index }) => {
      const [row] = await store.getTasks([id]);
      if (!row) throw new ConnectorError("not_found", `No task "${id}".`);
      const target = list ? await resolveList(list) : null;
      if (target && target.id !== row.listId) {
        await store.moveTaskToList({ taskId: id, listId: target.id });
        await log("task.moved", id, {
          title: row.title,
          list: target.name,
        });
      }
      if (parentTaskId !== undefined || index !== undefined) {
        const parent =
          parentTaskId === undefined
            ? target
              ? null
              : row.parentTaskId
            : parentTaskId;
        const siblings = await prisma.taskItem.count({
          where: { listId: target?.id ?? row.listId, parentTaskId: parent },
        });
        await store.moveTask({
          taskId: id,
          targetParentTaskId: parent,
          targetIndex: index ?? siblings,
        });
        if (!target)
          await log("task.moved", id, {
            title: row.title,
            list: row.list.name,
          });
      }
      return reload(id);
    },
  );

  tools.write(
    "tasks_create_list",
    {
      title: "Create task list",
      description: "Add a task list at the end of the rail.",
      input: { name: z.string().min(1).max(200) },
    },
    async ({ name }) => {
      const created = await store.createTaskList({ name });
      await log("task_list.created", created.id, { name });
      return { id: created.id, name: name.trim() };
    },
  );

  tools.write(
    "tasks_rename_list",
    {
      title: "Rename task list",
      description:
        "Rename a task list. Deleting and reordering lists stay with the user.",
      input: { list: listArg, name: z.string().min(1).max(200) },
      idempotent: true,
    },
    async ({ list, name }) => {
      const target = await resolveList(list);
      await store.updateTaskList({ id: target.id, name });
      await log("task_list.renamed", target.id, {
        name,
        previousName: target.name,
      });
      return { id: target.id, name: name.trim() };
    },
  );
}

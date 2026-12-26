# Tasks

Promises live in `docs/capabilities/tasks.yaml`.

## Task shape

A `TaskItem` has:

- `title`: at most 100 characters for agents (`TITLE_MAX` in `server/mcp/tasks-tools.ts`). Aim for 60. The DB column is still named `description`.
- `notes`: long text. It stays off the row and shows in the title's hover card and the phone sheet.
- `importance`: `normal`, `high` or `urgent`.
- `tags`: the task's labels, in kebab-case.
- `createdVia`: `mcp` or `ui`. It is null on old rows with no `task.created` event.
- `closingNote` and `closedAt`: set when status turns `complete` or `cancelled`, cleared on reopen.

Source is derived by `taskSource` in `services/tasks/task-labels.ts`: note if `sourceDocId`, else agent (`mcp`), you (`ui`) or unknown.

Lists (`TaskList`) stay in the database but the page does not show them. New tasks go to Inbox.

## Task links

`/tasks/<id>` opens Edit task, even for a task outside the list filters or closed more than 14 days ago. Closing the dialog returns to `/tasks` with the same filters. Missing tasks show a link back to Tasks.

## The Now order

`rankNow` and `sortNow` in `services/tasks/rank-now.ts` are the only place that defines the order. The Tasks page and `tasks_query` with `sort: "now"` both call them.

Tiers, first to last:

1. urgent
2. overdue
3. due today
4. high
5. due in the next 7 days
6. the rest

Inside a tier: earlier due date, then older task, then id. Closed tasks sort last. Tiers 1 to 4 are the page's **Now** section. The rest is **Later**.

"Today" is the day in the app's time zone (`DEFAULT_TIME_ZONE`, America/Indiana/Indianapolis), not the server's or browser's. An open tab checks for a new day once a minute and when it is shown again.

## Importance caps

Agents may hold at most 3 open urgent and 10 open high tasks (`IMPORTANCE_CAPS`, provisional). `importanceCapGuard` enforces this on `tasks_create` and `tasks_update`:

- It judges each task's final importance and status after the whole batch, so reopening a closed urgent task counts.
- A write that raises nothing at a level is never refused.
- An advisory lock holds until the write commits, so parallel writes cannot take the last slot.
- A refusal names every task open at that level.

The page has no cap, but its tasks count toward the agent's cap.

## Labels

- The label list is the `TaskLabel` table: a kebab-case name, a one-line meaning for agents, and an order. The editor (pencil beside Labels) adds, renames, merges (rename to another label's name) and removes labels, and rewrites the tags on tasks. A label typed on a task joins the list.
- `tasks_list_labels` returns the list. `tasks_create` and `tasks_update` take `labels` and refuse an unknown one. Nothing is written. The refusal returns the whole list and tells the agent to call `feedback_submit` (kind `missing`).
- Group by (`?group=`): when (default), label (a task sits under its first label), source.

## Tasks in notes

- A **task block** (`taskRef`) is a real task. In agent markdown it is `{{task:ID}} text` on its own line. A `{{task:ID}}` that names a missing task is refused.
- A **checkbox** (`checkItem`) is a plain note checkbox, not a task. A top-level `- [ ]` or `- [x]` line, or `[ ] ` typed in the editor, makes one. It only works at the top level.
- The editor's `/task` makes a task block. Ticking it sets the task's status. A `- [ ]` line over an existing task block keeps the task.
- `tasks_create` with `noteId` makes the task and adds its block to the end of that note, in one revision.
- `pnpm check:task-roundtrip` round-trips every stored task block through agent markdown and the write step, read only. Run it on a copy of production before changing either form. It must report 0 changed.

## Closures and mail links

- `tasks_update` takes `closingNote` with `complete` or `cancelled`. It goes on the task and into the `task.updated` event.
- Activity shows the note and a **Reopen** button. Reopen sets the task to waiting and clears `closingNote` and `closedAt`.
- **Show closed** on the Tasks page (`?closed=1`) adds tasks closed in the last 14 days.
- A task with `meta.message_id` gets a mail chip that opens `message://%3C<id>%3E`. A `gmail_url` stays as its own chip. Agents are told to store both when they can. The Mail link is untested on an iPhone.

## Open findings

- `task-lists.spec.ts` inline-title caret test fails about 3 in 8 local runs (also on main). CI retries pass it.
- Edit details can overwrite a field that an agent changed at the same time. There is no conflict check.
- Manual reorder is off. The drag code is still in the tree.
- A `- [x]` line over a task block closes the task but logs no `task.updated` event. Lines made from markdown in a note change status without a logged event.
- Agent markdown now writes tag-like text as `\<` in every note.
- Pathway export still reads lists, and an exported task gets no label.

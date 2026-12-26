import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { css } from "styled-system/css";
import { forgetQuery } from "~/features/live-sync/forget-query";
import type { TaskItem } from "~/services/tasks/tasks.service";
import { createTaskActions } from "./createTaskActions";
import { createTaskData } from "./createTaskData";
import { TaskEditorDialog } from "./TaskEditorDialog";
import { TaskEmptyState } from "./TaskEmptyState";
import { TaskGroupSections } from "./TaskGroupSections";
import { TaskLabelEditor } from "./TaskLabelEditor";
import { TaskLabelSelector } from "./TaskLabelSelector";
import { TaskListHeader } from "./TaskListHeader";
import { TaskQuickAdd } from "./TaskQuickAdd";
import { TaskTreeProvider } from "./TaskTreeContext";
import { TaskDueFilters } from "./TaskDueFilters";
import { TaskSheet } from "./TaskSheet";
import { TaskTagFilter } from "./TaskTagFilter";
import { changedTaskFields, summarizeTasks } from "./taskFormat";
import { handleRowKeyDown } from "./taskRowKeys";
import { isDescendantOf } from "./taskTreeOps";

const isTextEntryTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

const isInsideOverlay = (target: EventTarget | null) =>
  target instanceof Element &&
  !!target.closest('[role="menu"], [role="dialog"], [role="listbox"]');

export const TaskListsWorkspace = (props: {
  linkedTask?: TaskItem;
  onCloseTask?: () => void;
}) => {
  const data = createTaskData();
  const [editingLabels, setEditingLabels] = createSignal(false);

  const [editingTask, setEditingTask] = createSignal<TaskItem | null>(null);
  let quickAddRef: HTMLTextAreaElement | undefined;

  const actions = createTaskActions(data, {
    focusQuickAdd: () => quickAddRef?.focus(),
    openDetails: (task) => setEditingTask(task),
  });

  const parentChoices = () => {
    const parent = editingTask()?.parentTask;
    const tasks = data.taskItems();
    return parent && !data.tasksById().has(parent.id) ? [parent, ...tasks] : tasks;
  };

  const summary = createMemo(() =>
    summarizeTasks(data.taskItems(), actions.context.todayKey()),
  );
  const title = () => {
    const tag = data.tagFilter();
    return tag ? `#${tag}` : "All tasks";
  };
  const topTags = createMemo(() => {
    const counts = new Map<string, number>();
    for (const task of data.taskItems())
      for (const tag of task.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([tag]) => tag);
  });

  const selectLabel = (label: string | null) => {
    actions.resetForListChange();
    data.selectLabel(label);
  };

  onMount(() => {
    // Let the dialog mount before opening it. List refreshes must not reset the draft.
    const task = props.linkedTask;
    if (task) queueMicrotask(() => setEditingTask(task));
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTextEntryTarget(event.target)) return;
      if (isInsideOverlay(event.target) || editingTask()) return;
      if (
        event.key.toLowerCase() === "n" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        event.preventDefault();
        actions.startInlineCreate();
        return;
      }
      // Row shortcuts also work when focus sits on a row's buttons or the page.
      const active = actions.activeTaskId();
      const task = active ? data.tasksById().get(active) : undefined;
      if (task) {
        handleRowKeyDown(event, task, actions.context);
      } else if (event.key === "ArrowDown" && !event.altKey) {
        event.preventDefault();
        actions.selectFirst();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    onCleanup(() => window.removeEventListener("keydown", onKeyDown));
  });

  return (
    <div
      data-testid="tasks-page"
      class={css({
        display: "grid",
        gridTemplateColumns: {
          base: "minmax(0, 1fr)",
          lg: "13rem minmax(0, 1fr)",
        },
        gridTemplateRows: { base: "auto minmax(0, 1fr)", lg: "minmax(0, 1fr)" },
        columnGap: "8",
        rowGap: { base: "0.5", lg: "3" },
        flex: "1",
        minH: "0",
      })}
    >
      <TaskLabelSelector
        labels={data.labelItems()}
        counts={data.labelCounts()}
        total={data.openCount()}
        selected={data.tagFilter()}
        onSelect={selectLabel}
        onEdit={() => setEditingLabels(true)}
        groupBy={data.groupBy()}
        onGroupBy={data.setGroupBy}
        phoneTrailing={
          <Show
            when={actions.error()}
            fallback={
              <>
                {/* A phone has no room for both, so the tag chip takes over. */}
                <Show when={!data.tagFilter() || data.dueFilter()}>
                  <TaskDueFilters
                    overdue={summary().overdue}
                    dueToday={summary().dueToday}
                    active={data.dueFilter()}
                    onToggle={data.toggleDueFilter}
                  />
                </Show>
                <TaskTagFilter
                  tag={data.tagFilter()}
                  count={data.tagCount()}
                  onClear={data.toggleTagFilter}
                />
              </>
            }
          >
            {(message) => (
              <span
                role="alert"
                class={css({ minW: "0", fontSize: "sm", color: "red.11" })}
              >
                {message()}
              </span>
            )}
          </Show>
        }
      />

      <main
        class={css({
          display: "flex",
          flexDirection: "column",
          minH: "0",
          minW: "0",
          maxW: "56rem",
        })}
      >
        <TaskTreeProvider value={actions.context}>
          <TaskListHeader
            title={title()}
            summary={summary()}
            error={actions.error()}
            showClosed={data.showClosed()}
            onToggleClosed={() => data.setShowClosed(!data.showClosed())}
            dueFilter={data.dueFilter()}
            onToggleDue={data.toggleDueFilter}
            tagFilter={data.tagFilter()}
            tagCount={data.tagCount()}
            onClearTag={data.toggleTagFilter}
          />

          <TaskQuickAdd
            ref={(element) => (quickAddRef = element)}
            todayKey={actions.context.todayKey()}
            tags={topTags()}
            onSubmit={actions.quickAdd}
          />

          <div
            class={css({
              flex: "1",
              minH: "0",
              overflowY: "auto",
              mt: { base: "1", lg: "2" },
              mx: { base: "0", lg: "-1" },
              px: { base: "0", lg: "1" },
              pb: "6",
            })}
          >
            <Show
              when={data.rootIds().length > 0 || data.closedIds().length > 0}
            >
              <TaskGroupSections
                groups={[
                  ...data.groups(),
                  {
                    key: "closed",
                    title: "Closed, last 14 days",
                    ids: data.closedIds(),
                  },
                ]}
              />
            </Show>

            <Show when={data.tasks.latest && data.taskItems().length === 0}>
              <TaskEmptyState title="No tasks yet" compact>
                Type one in the line above, or type /task in a note. A checkbox
                made with [ ] stays in its note.
              </TaskEmptyState>
            </Show>

            <Show
              when={
                data.tasks.latest &&
                data.taskItems().length > 0 &&
                data.rootIds().length === 0 &&
                !actions.inlineCreate()
              }
            >
              <Show when={data.tagFilter()}>
                {(tag) => (
                  <TaskEmptyState
                    title={`No open tasks labelled #${tag()}`}
                    compact
                  />
                )}
              </Show>
            </Show>
          </div>
          <TaskSheet />
        </TaskTreeProvider>
      </main>

      <TaskEditorDialog
        open={!!editingTask()}
        mode="edit"
        task={editingTask()}
        parentTaskId={editingTask()?.parentTaskId ?? null}
        parentOptions={parentChoices()
          .filter((task) => {
            const editing = editingTask();
            // A task cannot move under itself or its subtasks.
            return (
              !editing ||
              (task.id !== editing.id &&
                !isDescendantOf(data.tasksById(), task.id, editing.id))
            );
          })
          .map((task) => ({
            id: task.id,
            label: task.title.slice(0, 80),
          }))}
        onClose={() => {
          const task = editingTask();
          setEditingTask(null);
          if (props.onCloseTask) props.onCloseTask();
          else if (task) actions.select(task.id);
        }}
        onSubmit={async (value) => {
          const task = editingTask();
          if (!task) return;
          const { parentTaskId, ...form } = value;
          // editingTask is the task as the dialog opened, so an agent's
          // edits to fields left alone here are kept.
          const fields = changedTaskFields(task, form);
          if (Object.keys(fields).length) {
            actions.patchTask(task.id, fields);
            await actions.runUpdateTask({ id: task.id, ...fields });
          }
          if (parentTaskId !== task.parentTaskId) {
            const siblings = data.children().get(parentTaskId) ?? [];
            await actions.runMoveTask({
              taskId: task.id,
              targetParentTaskId: parentTaskId,
              targetIndex: siblings.length,
            });
          }
          // The link closes into a new list. Discard its pre-edit SSR snapshot.
          if (props.linkedTask) await forgetQuery(["task-"]);
          else {
            data.refreshTasks();
            data.refreshLabels();
          }
        }}
        onDelete={async () => {
          const task = editingTask();
          if (!task) return;
          // Closing a link leaves this workspace. Wait for the delete first.
          if (props.linkedTask) {
            await actions.runDeleteTask({ id: task.id });
            await forgetQuery(["task-"]);
          } else actions.context.deleteTask(task);
        }}
      />

      <TaskLabelEditor
        open={editingLabels()}
        onOpenChange={setEditingLabels}
        labels={data.labelItems()}
        counts={data.labelCounts()}
        onChanged={() => {
          data.refreshLabels();
          data.refreshTasks();
        }}
      />
    </div>
  );
};

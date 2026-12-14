import { useAction } from "@solidjs/router";
import { useToasts } from "~/components/Toast";
import { batch, createEffect, createSignal, onCleanup } from "solid-js";
import {
  createTask,
  deleteTask,
  moveTask,
  moveTaskToList,
  updateTask,
  type TaskItem,
  type TaskStatus,
} from "~/services/tasks/tasks.service";
import type { TaskData } from "./createTaskData";
import { addDaysToKey, isDoneStatus } from "./taskFormat";
import {
  formatTaskTitle,
  parseTaskInput,
  type ParsedTaskInput,
} from "./taskTitle";
import {
  deleteTaskLocally,
  insertTaskLocally,
  isDescendantOf,
  moveTaskLocally,
  removeSubtreeLocally,
} from "./taskTreeOps";
import type {
  DropKind,
  InlineCreateState,
  InlineEditState,
  MoveDirection,
  TaskTreeContextValue,
} from "./TaskTreeContext";

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

export const createTaskActions = (
  data: TaskData,
  options: { focusQuickAdd: () => void; openDetails: (task: TaskItem) => void },
) => {
  // Marks each save so the live refresh skips this tab's own echo.
  const local =
    <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
    (...args: A) => {
      data.noteLocalWrite();
      return run(...args);
    };
  const runCreateTask = local(useAction(createTask));
  const runUpdateTask = local(useAction(updateTask));
  const runDeleteTask = local(useAction(deleteTask));
  const runMoveTask = local(useAction(moveTask));
  const runMoveToList = local(useAction(moveTaskToList));

  const todayKey = data.todayKey;
  const [expandedIds, setExpandedIds] = createSignal<Set<string>>(new Set());
  const [activeTaskId, setActiveTaskId] = createSignal<string | null>(null);
  const [focusTaskId, setFocusTaskId] = createSignal<string | null>(null);
  const [draggingTaskId, setDraggingTaskId] = createSignal<string | null>(null);
  const [activeDrop, setActiveDrop] = createSignal<{
    taskId: string;
    kind: DropKind;
  } | null>(null);
  const [inlineEdit, setInlineEdit] = createSignal<InlineEditState | null>(
    null,
  );
  const [inlineCreate, setInlineCreate] =
    createSignal<InlineCreateState | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [revealTaskId, setRevealTaskId] = createSignal<string | null>(null);
  const [sheetOpen, setSheetOpen] = createSignal(false);
  const [sheetTaskId, setSheetTaskId] = createSignal<string | null>(null);
  const toasts = useToasts();

  // Drop selection/edit state for tasks that disappeared (deleted, list switch).
  createEffect(() => {
    const byId = data.tasksById();
    if (activeTaskId() && !byId.has(activeTaskId()!)) setActiveTaskId(null);
    const edit = inlineEdit();
    if (edit && !byId.has(edit.taskId)) setInlineEdit(null);
  });

  // Optimistic writes reach the server one at a time, in order, and the tree
  // refetches only after they have been idle for a moment. Otherwise a
  // refetch for an earlier write can commit after a later optimistic edit and
  // revert it on screen, and the next keyboard move acts on the stale order.
  const RECONCILE_DELAY_MS = 400;
  let writeQueue: Promise<unknown> = Promise.resolve();
  let pendingWrites = 0;
  let reconcileTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(reconcileTimer));

  const scheduleReconcile = () => {
    clearTimeout(reconcileTimer);
    if (pendingWrites > 0) return;
    reconcileTimer = setTimeout(() => {
      if (pendingWrites === 0) data.refreshTasks();
    }, RECONCILE_DELAY_MS);
  };

  const queueWrite = (
    scope: string,
    fallback: string,
    write: () => Promise<unknown>,
  ) => {
    pendingWrites += 1;
    clearTimeout(reconcileTimer);
    writeQueue = writeQueue.then(() =>
      write()
        .catch((err) => {
          console.error(`[tasks] ${scope} failed`, err);
          setError(errorMessage(err, fallback));
        })
        .finally(() => {
          pendingWrites -= 1;
          scheduleReconcile();
        }),
    );
  };

  const select = (taskId: string | null, focus = true) =>
    batch(() => {
      setActiveTaskId(taskId);
      setFocusTaskId(focus ? taskId : null);
    });

  const expand = (taskId: string) =>
    setExpandedIds((current) =>
      current.has(taskId) ? current : new Set(current).add(taskId),
    );
  const collapse = (taskId: string) =>
    setExpandedIds((current) => {
      if (!current.has(taskId)) return current;
      const next = new Set(current);
      next.delete(taskId);
      return next;
    });

  const siblingsOf = (parentTaskId: string | null) =>
    data.children().get(parentTaskId) ?? [];
  const indexOf = (task: TaskItem) =>
    siblingsOf(task.parentTaskId).findIndex((t) => t.id === task.id);

  /** Ids in on-screen order, used for arrow-key selection. */
  const visibleIds = () => {
    const ordered: string[] = [];
    const walk = (ids: string[]) => {
      for (const id of ids) {
        ordered.push(id);
        if (expandedIds().has(id)) walk(data.treeChildIds(id));
      }
    };
    walk(data.rootIds());
    if (data.showDone()) walk(data.doneRootIds());
    return ordered;
  };

  const patchTask = (taskId: string, patch: Partial<TaskItem>) =>
    data.mutateTasks((current) =>
      current?.map((task) =>
        task.id === taskId ? { ...task, ...patch } : task,
      ),
    );

  // ---- status ----------------------------------------------------------
  const setStatus = (task: TaskItem, status: TaskStatus) => {
    if (task.status === status) return;
    setError(null);
    if (isDoneStatus(status) && !data.showDone())
      data.markRecentlyDone(task.id);
    patchTask(task.id, { status });
    queueWrite("status update", "Could not update status", () =>
      runUpdateTask({ id: task.id, status }),
    );
  };

  const toggleStatus = (task: TaskItem, status: TaskStatus) =>
    setStatus(task, task.status === status ? "waiting" : status);

  const taskName = (task: TaskItem) => {
    const line = task.title.split("\n")[0];
    return line.length > 32 ? `${line.slice(0, 32)}…` : line;
  };

  const updateFields = (task: TaskItem, patch: Partial<TaskItem>) => {
    setError(null);
    patchTask(task.id, patch);
    queueWrite("task update", "Could not save task", () =>
      runUpdateTask({ id: task.id, ...patch }),
    );
  };

  /** Toggles done for touch, where a stray tap needs a way back. */
  const finishTask = (task: TaskItem) => {
    if (task.status === "complete") return setStatus(task, "waiting");
    const previous = task.status;
    setStatus(task, "complete");
    toasts.show({
      message: `Done: ${taskName(task)}`,
      type: "success",
      timeoutMs: 5000,
      actionLabel: "Undo",
      onClick: () => setStatus({ ...task, status: "complete" }, previous),
    });
  };

  const snoozeTask = (task: TaskItem) => {
    const previous = task.dueDate;
    updateFields(task, { dueDate: addDaysToKey(todayKey(), 1) });
    toasts.show({
      message: `Tomorrow: ${taskName(task)}`,
      timeoutMs: 5000,
      actionLabel: "Undo",
      onClick: () => updateFields(task, { dueDate: previous }),
    });
  };

  // ---- create ----------------------------------------------------------
  const insertCreated = async (
    parsed: ParsedTaskInput,
    parentTaskId: string | null,
    targetIndex: number,
  ) => {
    // A subtask joins its parent's list; a new top-level task goes to the
    // narrowed list, or to Inbox (server side) when every list is shown.
    const parentListId = parentTaskId
      ? data.tasksById().get(parentTaskId)?.listId
      : undefined;
    const payload = {
      listId: parentListId ?? data.selectedListId() ?? undefined,
      title: parsed.title,
      tags: parsed.tags,
      dueDate: parsed.dueDate ?? null,
      durationMinutes: parsed.durationMinutes ?? null,
      parentTaskId,
      targetIndex,
    };
    const created = await runCreateTask(payload);
    const now = new Date().toISOString();
    data.mutateTasks((current) =>
      insertTaskLocally(
        current ?? [],
        {
          id: created.id,
          listId: created.listId,
          listName: data
            .mergedLists()
            .find((list) => list.id === created.listId)?.name,
          title: payload.title,
          notes: null,
          importance: "normal",
          status: "waiting",
          dueDate: payload.dueDate,
          durationMinutes: payload.durationMinutes,
          tags: payload.tags,
          meta: null,
          parentTaskId,
          sortOrder: targetIndex,
          createdAt: now,
          updatedAt: now,
        },
        targetIndex,
      ),
    );
    scheduleReconcile();
    data.refreshLists();
    return created.id;
  };

  const quickAdd = async (parsed: ParsedTaskInput) => {
    setError(null);
    const id = await insertCreated(parsed, null, siblingsOf(null).length);
    batch(() => {
      setActiveTaskId(id);
      setRevealTaskId(id);
    });
  };

  const addSubtaskNow = (task: TaskItem, text: string) => {
    const parsed = parseTaskInput(text, todayKey());
    expand(task.id);
    insertCreated(parsed, task.id, siblingsOf(task.id).length).catch((err) =>
      setError(errorMessage(err, "Could not add subtask")),
    );
  };

  const startInlineCreate = () => {
    const active = activeTaskId()
      ? data.tasksById().get(activeTaskId()!)
      : undefined;
    // Rows across lists are ranked, not placed, so a new task starts in quick add.
    if (!active || data.allLists()) {
      options.focusQuickAdd();
      return;
    }
    batch(() => {
      setInlineEdit(null);
      setInlineCreate({
        parentTaskId: active.parentTaskId,
        afterTaskId: active.id,
        targetIndex: indexOf(active) + 1,
        value: "",
        saving: false,
        error: null,
      });
    });
  };

  /** Rows the tree draws under a parent (null = top level), in order. */
  const drawnIds = (parentTaskId: string | null) =>
    parentTaskId ? data.treeChildIds(parentTaskId) : data.rootIds();

  const addSubtask = (task: TaskItem) => {
    // Anchor the draft to a child the tree draws here. Across lists, open
    // children are ranked at the top level instead, so the draft opens first.
    const visible = drawnIds(task.id);
    batch(() => {
      expand(task.id);
      setInlineEdit(null);
      setActiveTaskId(task.id);
      setInlineCreate({
        parentTaskId: task.id,
        afterTaskId: visible[visible.length - 1] ?? null,
        targetIndex: siblingsOf(task.id).length,
        value: "",
        saving: false,
        error: null,
      });
    });
  };

  const inlineCreateSubmit = async () => {
    const draft = inlineCreate();
    if (!draft || draft.saving) return;
    const parsed = parseTaskInput(draft.value, todayKey());
    if (!parsed.title) {
      if (!draft.value.trim()) setInlineCreate(null);
      else setInlineCreate({ ...draft, error: "Add a title" });
      return;
    }
    setInlineCreate({ ...draft, saving: true, error: null });
    // Opening an edit, cancelling, or switching lists while the insert runs
    // replaces this draft; the late result must not bring it back.
    const stillOpen = () => inlineCreate()?.saving === true;
    try {
      const id = await insertCreated(
        parsed,
        draft.parentTaskId,
        draft.targetIndex,
      );
      if (!stillOpen()) return;
      // Stay in flow: the next draft opens right below the one just created,
      // or stays put when the new row is drawn elsewhere (ranked across lists).
      const drawnHere =
        !data.allLists() || drawnIds(draft.parentTaskId).includes(id);
      batch(() => {
        setActiveTaskId(id);
        setInlineCreate({
          ...draft,
          afterTaskId: drawnHere ? id : draft.afterTaskId,
          targetIndex: draft.targetIndex + 1,
          value: "",
          saving: false,
          error: null,
        });
      });
    } catch (err) {
      const message = errorMessage(err, "Could not add task");
      if (!stillOpen()) {
        setError(message);
        return;
      }
      setInlineCreate({ ...draft, saving: false, error: message });
    }
  };

  const inlineCreateCancel = () => {
    const draft = inlineCreate();
    setInlineCreate(null);
    const anchor = draft?.afterTaskId ?? draft?.parentTaskId ?? null;
    if (anchor) select(anchor);
  };

  // ---- inline edit -----------------------------------------------------
  const openInlineEdit = (task: TaskItem) => {
    // Enter saves in the inline field, so it cannot write a second line.
    if (task.title.includes("\n")) {
      options.openDetails(task);
      return;
    }
    batch(() => {
      setActiveTaskId(task.id);
      setInlineCreate(null);
      setInlineEdit({
        taskId: task.id,
        // The row keeps showing the tags, so the field holds only the title.
        value: formatTaskTitle(task.title, []),
        saving: false,
        error: null,
      });
    });
  };

  const inlineEditCancel = () => {
    const edit = inlineEdit();
    setInlineEdit(null);
    if (edit) select(edit.taskId);
  };

  const inlineEditSubmit = () => {
    const edit = inlineEdit();
    if (!edit || edit.saving) return;
    const task = data.tasksById().get(edit.taskId);
    if (!task) return setInlineEdit(null);

    const parsed = parseTaskInput(edit.value, todayKey());
    if (!parsed.title) {
      setInlineEdit({ ...edit, error: "Add a title" });
      return;
    }

    // Typed #tags add to the task's tags; "Edit details" removes them.
    const known = new Set(task.tags.map((tag) => tag.toLowerCase()));
    const added = parsed.tags.filter((tag) => !known.has(tag.toLowerCase()));
    const patch: Partial<TaskItem> = {
      title: parsed.title,
      tags: [...task.tags, ...added],
    };
    if (parsed.dueDate !== undefined) patch.dueDate = parsed.dueDate;
    if (parsed.durationMinutes !== undefined)
      patch.durationMinutes = parsed.durationMinutes;

    const unchanged =
      patch.title === task.title &&
      added.length === 0 &&
      parsed.dueDate === undefined &&
      parsed.durationMinutes === undefined;

    batch(() => {
      setInlineEdit(null);
      if (document.activeElement?.tagName === "TEXTAREA") select(task.id);
    });
    if (unchanged) return;

    setError(null);
    patchTask(task.id, patch);
    queueWrite("title update", "Could not save task", () =>
      runUpdateTask({ id: task.id, ...patch }),
    );
  };

  // ---- delete ----------------------------------------------------------
  const removeTask = (task: TaskItem) => {
    setError(null);
    const ids = visibleIds();
    const nextId =
      ids[ids.indexOf(task.id) + 1] ?? ids[ids.indexOf(task.id) - 1] ?? null;
    data.mutateTasks((current) => deleteTaskLocally(current ?? [], task.id));
    select(nextId);
    queueWrite("delete", "Could not delete task", () =>
      runDeleteTask({ id: task.id }).then(() => data.refreshLists()),
    );
  };

  /** Sends a task, with its subtasks, to the end of another list. */
  const moveToList = (task: TaskItem, listId: string) => {
    setError(null);
    if (data.allLists()) {
      // Every list is on screen, so the row stays and only its list changes.
      const name = data.mergedLists().find((list) => list.id === listId)?.name;
      patchTask(task.id, { listId, listName: name });
      queueWrite("move to list", "Could not move task", () =>
        runMoveToList({ taskId: task.id, listId }).then(() =>
          data.refreshLists(),
        ),
      );
      return;
    }
    const ids = visibleIds();
    const nextId =
      ids[ids.indexOf(task.id) + 1] ?? ids[ids.indexOf(task.id) - 1] ?? null;
    data.mutateTasks((current) => removeSubtreeLocally(current ?? [], task.id));
    select(nextId);
    queueWrite("move to list", "Could not move task", () =>
      runMoveToList({ taskId: task.id, listId }).then(() =>
        data.refreshLists(),
      ),
    );
  };

  // ---- moves -----------------------------------------------------------
  const applyMove = (
    taskId: string,
    parentTaskId: string | null,
    targetIndex: number,
  ) => {
    setError(null);
    if (parentTaskId) expand(parentTaskId);
    data.mutateTasks((current) =>
      current
        ? moveTaskLocally(current, taskId, parentTaskId, targetIndex)
        : current,
    );
    // A row must not take focus from the open sheet.
    select(taskId, !sheetOpen());
    queueWrite("move", "Could not move task", () =>
      runMoveTask({ taskId, targetParentTaskId: parentTaskId, targetIndex }),
    );
  };

  const canMove = (taskId: string, direction: MoveDirection) => {
    const task = data.tasksById().get(taskId);
    // Across lists the order is the Now rank, so rows cannot be moved by hand.
    if (!task || data.allLists()) return false;
    if (direction === "left") return !!task.parentTaskId;
    const visible = data.visibleChildIds(task.parentTaskId);
    const index = visible.indexOf(taskId);
    if (direction === "down") return index >= 0 && index < visible.length - 1;
    return index > 0;
  };

  const moveByKeyboard = (taskId: string, direction: MoveDirection) => {
    const task = data.tasksById().get(taskId);
    if (!task || data.allLists()) return;
    const index = indexOf(task);
    if (index < 0) return;
    // Step over hidden (done) siblings so every press visibly moves the row.
    const visible = data.visibleChildIds(task.parentTaskId);
    const visibleIndex = visible.indexOf(taskId);
    const neighbor = (offset: number) => {
      const id = visible[visibleIndex + offset];
      return id ? data.tasksById().get(id) : undefined;
    };

    if (direction === "up") {
      const previous = neighbor(-1);
      if (previous) applyMove(taskId, task.parentTaskId, indexOf(previous));
      return;
    }
    if (direction === "down") {
      const next = neighbor(1);
      // moveTaskLocally/server both treat the index as pre-removal.
      if (next) applyMove(taskId, task.parentTaskId, indexOf(next) + 1);
      return;
    }
    if (direction === "right") {
      const previous = neighbor(-1);
      if (previous)
        applyMove(taskId, previous.id, siblingsOf(previous.id).length);
      return;
    }
    if (task.parentTaskId) {
      const parent = data.tasksById().get(task.parentTaskId);
      if (parent) applyMove(taskId, parent.parentTaskId, indexOf(parent) + 1);
    }
  };

  const drop = (
    targetTaskId: string,
    kind: DropKind,
    draggedTaskId: string | null,
  ) => {
    const movingId = draggedTaskId || draggingTaskId();
    batch(() => {
      setDraggingTaskId(null);
      setActiveDrop(null);
    });
    if (!movingId || movingId === targetTaskId || data.allLists()) return;
    const target = data.tasksById().get(targetTaskId);
    if (!target || isDescendantOf(data.tasksById(), targetTaskId, movingId))
      return;

    if (kind === "inside") {
      return applyMove(movingId, target.id, siblingsOf(target.id).length);
    }
    const index = indexOf(target);
    if (index < 0) return;
    applyMove(
      movingId,
      target.parentTaskId,
      kind === "before" ? index : index + 1,
    );
  };

  const dropToRoot = (draggedTaskId: string | null) => {
    const movingId = draggedTaskId || draggingTaskId();
    batch(() => {
      setDraggingTaskId(null);
      setActiveDrop(null);
    });
    if (movingId) applyMove(movingId, null, siblingsOf(null).length);
  };

  // ---- selection -------------------------------------------------------
  const selectAdjacent = (taskId: string, direction: "up" | "down") => {
    const ids = visibleIds();
    const index = ids.indexOf(taskId);
    const next = ids[direction === "up" ? index - 1 : index + 1];
    if (next) select(next);
  };

  const selectFirst = () => {
    const first = visibleIds()[0];
    if (first) select(first);
  };

  const navigateTree = (taskId: string, direction: "left" | "right") => {
    const task = data.tasksById().get(taskId);
    if (!task) return;
    const childIds = data.treeChildIds(task.id);
    if (direction === "right") {
      if (!childIds.length) return;
      if (!expandedIds().has(task.id)) return expand(task.id);
      return select(childIds[0]);
    }
    if (expandedIds().has(task.id) && childIds.length) return collapse(task.id);
    if (task.parentTaskId) select(task.parentTaskId);
  };

  const clearSelection = () => {
    select(null);
    const element = document.activeElement;
    if (element instanceof HTMLElement) element.blur();
  };

  const resetForListChange = () =>
    batch(() => {
      setActiveTaskId(null);
      setFocusTaskId(null);
      setInlineEdit(null);
      setInlineCreate(null);
      setError(null);
    });

  const context: TaskTreeContextValue = {
    todayKey,
    task: (taskId) => data.tasksById().get(taskId),
    childIds: data.visibleChildIds,
    treeChildIds: data.treeChildIds,
    progress: (taskId) => data.progress().get(taskId) ?? { done: 0, total: 0 },
    expandedIds,
    activeTaskId,
    tabStopId: () => {
      const active = activeTaskId();
      if (active && data.tasksById().has(active)) return active;
      return data.rootIds()[0] ?? null;
    },
    revealTaskId,
    revealSettled: (taskId) => {
      if (revealTaskId() === taskId) setRevealTaskId(null);
    },
    focusTaskId,
    draggingTaskId,
    activeDrop,
    inlineEdit,
    inlineCreate,
    toggleExpanded: (taskId) =>
      expandedIds().has(taskId) ? collapse(taskId) : expand(taskId),
    dragStart: (taskId) =>
      batch(() => {
        setDraggingTaskId(taskId);
        setActiveDrop(null);
        setActiveTaskId(taskId);
      }),
    dragEnd: () =>
      batch(() => {
        setDraggingTaskId(null);
        setActiveDrop(null);
      }),
    dragOver: (taskId, kind) => {
      const current = activeDrop();
      if (current?.taskId !== taskId || current.kind !== kind)
        setActiveDrop({ taskId, kind });
    },
    drop,
    activate: (taskId) => setActiveTaskId(taskId),
    clearSelection,
    focusSettled: (taskId) => {
      if (focusTaskId() === taskId) setFocusTaskId(null);
    },
    selectAdjacent,
    navigateTree,
    moveByKeyboard,
    openInlineEdit,
    inlineEditChange: (value) =>
      setInlineEdit((current) =>
        current ? { ...current, value, error: null } : current,
      ),
    inlineEditSubmit,
    inlineEditCancel,
    inlineCreateChange: (value) =>
      setInlineCreate((current) =>
        current ? { ...current, value, error: null } : current,
      ),
    inlineCreateSubmit: () => void inlineCreateSubmit(),
    inlineCreateCancel,
    openDetails: (task) => {
      batch(() => {
        setInlineEdit(null);
        setInlineCreate(null);
        setActiveTaskId(task.id);
      });
      options.openDetails(task);
    },
    setStatus,
    toggleStatus,
    addSubtask,
    deleteTask: removeTask,
    updateFields,
    finishTask,
    snoozeTask,
    addSubtaskNow,
    canMove,
    sheetOpen,
    sheetTask: () => {
      const id = sheetTaskId();
      return id ? data.tasksById().get(id) ?? null : null;
    },
    openSheet: (task) =>
      batch(() => {
        setSheetTaskId(task.id);
        setSheetOpen(true);
      }),
    closeSheet: () => setSheetOpen(false),
    isFilterTag: data.isFilterTag,
    toggleTagFilter: data.toggleTagFilter,
    otherLists: (task) =>
      data
        .mergedLists()
        .filter((list) => list.id !== task.listId)
        .map((list) => ({ id: list.id, name: list.name })),
    moveToList,
    canReorder: () => !data.allLists(),
    listChip: (task) =>
      data.allLists()
        ? {
            id: task.listId,
            name:
              task.listName ??
              data.mergedLists().find((list) => list.id === task.listId)
                ?.name ??
              "",
          }
        : null,
    filterList: (listId) => {
      resetForListChange();
      data.selectList(listId);
    },
  };

  return {
    context,
    error,
    setError,
    quickAdd,
    startInlineCreate,
    selectFirst,
    selectAdjacent,
    clearSelection,
    dropToRoot,
    resetForListChange,
    select,
    patchTask,
    runUpdateTask,
    runMoveTask,
    activeTaskId,
    draggingTaskId,
    inlineEdit,
    inlineCreate,
    setDropToRoot: () => setActiveDrop(null),
  };
};

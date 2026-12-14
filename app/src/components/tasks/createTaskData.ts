import { useSearchParams } from "@solidjs/router";
import {
  createMemo,
  createResource,
  createSignal,
  onCleanup,
  onMount,
} from "solid-js";
import { useAppChanges } from "~/features/live-sync/NoteLiveSyncProvider";
import {
  fetchTaskLabels,
  fetchTaskTree,
  type TaskItem,
} from "~/services/tasks/tasks.service";
import { sortNow, todayKeyAt } from "~/services/tasks/rank-now";
import { isDoneStatus, matchesDueFilter, type DueFilter } from "./taskFormat";
import { groupTasks, TASK_GROUP_BYS, type TaskGroupBy } from "./taskGroups";
import { buildOpenIndex, groupChildren } from "./taskTreeOps";

/**
 * The label list and every open task, flat in the Now order (sortNow) and
 * split into sections by `?group=` (when, label or source; when by default).
 * `?tag=` narrows the view to one label, and `?due=overdue` or `?due=today`
 * to those tasks. A task finished during this visit keeps its row until the
 * view changes.
 */
export const createTaskData = () => {
  const [searchParams, setSearchParams] = useSearchParams<{
    due?: string;
    tag?: string;
    closed?: string;
    group?: string;
  }>();
  // The app's zone, not the browser's or the server's: the server render and
  // hydration must rank against the same day, or the sections differ and
  // hydration throws. A tab left open overnight moves to the new day when it
  // is shown again, or within a minute while it stays open.
  const [todayKey, setTodayKey] = createSignal(todayKeyAt());
  onMount(() => {
    const refreshToday = () => setTodayKey(todayKeyAt());
    const timer = setInterval(refreshToday, 60_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") refreshToday();
    };
    document.addEventListener("visibilitychange", onVisible);
    onCleanup(() => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    });
  });
  const [labelsNonce, setLabelsNonce] = createSignal(0);
  const [tasksNonce, setTasksNonce] = createSignal(0);
  const [recentlyDone, setRecentlyDone] = createSignal<Set<string>>(new Set());

  const [labels] = createResource(
    () => labelsNonce(),
    (refresh) => fetchTaskLabels({ refresh }),
  );
  const labelItems = createMemo(() => labels.latest ?? []);

  // Optimistic edits made while a fetch is in flight would be overwritten by
  // its older rows, so such a result keeps the local rows instead. Every edit
  // is followed by a refresh once its write lands, which reconciles them.
  let localEdits = 0;
  const [tasks, { mutate }] = createResource<
    TaskItem[],
    { refresh: number; closed: boolean }
  >(
    () => ({ refresh: tasksNonce(), closed: searchParams.closed === "1" }),
    async (source, info) => {
      const editsAtStart = localEdits;
      const rows = await fetchTaskTree(source);
      if (localEdits !== editsAtStart && info.value) {
        console.debug("[tasks] kept local rows over a stale fetch");
        return info.value;
      }
      // The fetch leaves out closed tasks, so a task finished during this
      // visit keeps its local row instead of dropping out under the user.
      if (info.value) {
        const fetched = new Set(rows.map((row) => row.id));
        const kept = info.value.filter(
          (task) => recentlyDone().has(task.id) && !fetched.has(task.id),
        );
        if (kept.length) return [...rows, ...kept];
      }
      return rows;
    },
  );
  const mutateTasks = (
    update: (current: TaskItem[] | undefined) => TaskItem[] | undefined,
  ) => {
    localEdits += 1;
    mutate(update);
  };

  const taskItems = createMemo<TaskItem[]>(() => tasks.latest ?? []);
  const tasksById = createMemo(
    () => new Map(taskItems().map((task) => [task.id, task])),
  );
  const children = createMemo(() => groupChildren(taskItems()));
  const hasOpen = createMemo(() => buildOpenIndex(children()));

  const dueFilter = (): DueFilter | null =>
    searchParams.due === "overdue" || searchParams.due === "today"
      ? searchParams.due
      : null;
  const toggleDueFilter = (filter: DueFilter) =>
    setSearchParams(
      { due: dueFilter() === filter ? undefined : filter },
      { replace: true },
    );

  const groupBy = (): TaskGroupBy =>
    TASK_GROUP_BYS.find((by) => by === searchParams.group) ?? "when";
  const setGroupBy = (by: TaskGroupBy) =>
    setSearchParams(
      { group: by === "when" ? undefined : by },
      { replace: true },
    );

  const tagFilter = () =>
    typeof searchParams.tag === "string" ? searchParams.tag : null;
  /** Narrows the view to one label, or shows every task for null. */
  const selectLabel = (label: string | null) => {
    setRecentlyDone(new Set<string>());
    setSearchParams(
      { tag: label ?? undefined, due: undefined },
      { replace: true },
    );
  };
  const isFilterTag = (tag: string) =>
    tagFilter()?.toLowerCase() === tag.toLowerCase();
  const toggleTagFilter = (tag: string) =>
    setSearchParams(
      { tag: isFilterTag(tag) ? undefined : tag },
      { replace: true },
    );
  const matchesTag = (task: TaskItem) =>
    !tagFilter() || task.tags.some(isFilterTag);

  const isVisibleInActive = (task: TaskItem) =>
    !isDoneStatus(task.status) ||
    recentlyDone().has(task.id) ||
    hasOpen()(task);

  /** Subtasks of a parent that are open or have open subtasks. */
  const visibleChildIds = (parentTaskId: string | null) =>
    (children().get(parentTaskId) ?? [])
      .filter(isVisibleInActive)
      .map((task) => task.id);

  /**
   * Open tasks, subtasks included, flat in the Now order and split into the
   * chosen sections. A task finished during this visit keeps its place.
   */
  const groups = createMemo(() => {
    const due = dueFilter();
    const today = todayKey();
    const rows = taskItems()
      .filter(
        (task) =>
          (!isDoneStatus(task.status) || recentlyDone().has(task.id)) &&
          matchesTag(task) &&
          (!due || matchesDueFilter(task, due, today)),
      )
      .map((task) =>
        recentlyDone().has(task.id)
          ? { ...task, status: "waiting" as const }
          : task,
      );
    return groupTasks(
      sortNow(rows, today),
      groupBy(),
      labelItems().map((label) => label.name),
      today,
    );
  });

  /** Tasks closed in the last 14 days, newest first, below the sections. */
  const showClosed = () => searchParams.closed === "1";
  const setShowClosed = (value: boolean) =>
    setSearchParams({ closed: value ? "1" : undefined }, { replace: true });
  const closedIds = createMemo(() => {
    if (!showClosed()) return [];
    return taskItems()
      .filter(
        (task) =>
          isDoneStatus(task.status) &&
          !recentlyDone().has(task.id) &&
          !!task.closedAt &&
          matchesTag(task),
      )
      .sort((a, b) => (b.closedAt ?? "").localeCompare(a.closedAt ?? ""))
      .map((task) => task.id);
  });

  /** Every drawn row's id at the top level, in screen order. */
  const rootIds = createMemo(() => groups().flatMap((group) => group.ids));
  const flatIds = createMemo(() => new Set([...rootIds(), ...closedIds()]));
  /**
   * Subtasks the tree nests under a row. Every open task is already drawn at
   * the top level, so this holds only closed subtasks that have open ones.
   */
  const treeChildIds = (parentTaskId: string) =>
    visibleChildIds(parentTaskId).filter((id) => !flatIds().has(id));

  /** Open tasks per label name, for the label filter's counts. */
  const labelCounts = createMemo(() => {
    const counts = new Map<string, number>();
    for (const task of taskItems()) {
      if (isDoneStatus(task.status)) continue;
      for (const tag of task.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return counts;
  });
  const openCount = createMemo(
    () => taskItems().filter((task) => !isDoneStatus(task.status)).length,
  );
  const tagCount = createMemo(
    () =>
      taskItems().filter(
        (task) => matchesTag(task) && !isDoneStatus(task.status),
      ).length,
  );

  const progress = createMemo(() => {
    const result = new Map<string, { done: number; total: number }>();
    const walk = (task: TaskItem): { done: number; total: number } => {
      const cached = result.get(task.id);
      if (cached) return cached;
      const totals = { done: 0, total: 0 };
      for (const child of children().get(task.id) ?? []) {
        const nested = walk(child);
        totals.total += 1 + nested.total;
        totals.done += (isDoneStatus(child.status) ? 1 : 0) + nested.done;
      }
      result.set(task.id, totals);
      return totals;
    };
    for (const task of taskItems()) walk(task);
    return result;
  });

  const markRecentlyDone = (taskId: string) =>
    setRecentlyDone((current) => new Set(current).add(taskId));

  const refreshLabels = () => setLabelsNonce((value) => value + 1);
  const refreshTasks = () => setTasksNonce((value) => value + 1);

  // Agents and other tabs change tasks too. This tab's own saves echo back
  // as events, and a refetch mid-edit would fight its optimistic state, so
  // an event within 2s of a local save waits until that window has passed.
  const ECHO_WINDOW_MS = 2_000;
  let localWriteAt = 0;
  let deferred: ReturnType<typeof setTimeout> | undefined;
  const noteLocalWrite = () => {
    localWriteAt = Date.now();
  };
  const refreshFromRemote = () => {
    clearTimeout(deferred);
    const wait = localWriteAt + ECHO_WINDOW_MS - Date.now();
    if (wait > 0) {
      deferred = setTimeout(refreshFromRemote, wait);
      return;
    }
    refreshLabels();
    refreshTasks();
  };
  useAppChanges("tasks", refreshFromRemote);
  onCleanup(() => clearTimeout(deferred));

  return {
    labels,
    labelItems,
    labelCounts,
    openCount,
    groups,
    groupBy,
    setGroupBy,
    selectLabel,
    tasks,
    taskItems,
    tasksById,
    children,
    mutateTasks,
    showClosed,
    setShowClosed,
    closedIds,
    dueFilter,
    toggleDueFilter,
    todayKey,
    tagFilter,
    isFilterTag,
    toggleTagFilter,
    tagCount,
    rootIds,
    visibleChildIds,
    treeChildIds,
    progress,
    markRecentlyDone,
    refreshLabels,
    refreshTasks,
    noteLocalWrite,
  };
};

export type TaskData = ReturnType<typeof createTaskData>;

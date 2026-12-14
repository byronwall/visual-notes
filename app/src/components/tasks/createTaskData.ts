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
  fetchTaskLists,
  fetchTaskTree,
  type TaskItem,
  type TaskListItem,
} from "~/services/tasks/tasks.service";
import { isNow, sortNow, todayKeyAt } from "~/services/tasks/rank-now";
import { isDoneStatus, matchesDueFilter, type DueFilter } from "./taskFormat";
import { buildOpenIndex, groupChildren } from "./taskTreeOps";

/**
 * Lists, the selected list (persisted as `?list=`), its tasks, and the
 * derived display tree. Without `?list=` the page shows every open task across
 * lists in the Now order (sortNow), split into Now and Later; a list narrows
 * it to that list's own tree. Done tasks without open descendants are hidden
 * unless `?done=1`; tasks finished during this visit stay put until the list
 * changes. `?due=overdue` or `?due=today` narrows the view to those open
 * tasks, and `?tag=` to the tasks with that tag.
 */
export const createTaskData = () => {
  const [searchParams, setSearchParams] = useSearchParams<{
    list?: string;
    done?: string;
    due?: string;
    tag?: string;
    closed?: string;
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
  const [listsNonce, setListsNonce] = createSignal(0);
  const [tasksNonce, setTasksNonce] = createSignal(0);
  const [recentlyDone, setRecentlyDone] = createSignal<Set<string>>(new Set());

  const [lists, { mutate: mutateLists }] = createResource(
    () => listsNonce(),
    (refresh) => fetchTaskLists({ refresh }),
  );

  const mergedLists = createMemo<TaskListItem[]>(() => lists.latest ?? []);

  /** The list the view is narrowed to; null shows every list. */
  const selectedListId = createMemo(() => {
    const requested = searchParams.list;
    if (!requested) return null;
    // Until the lists load, trust the URL so the first fetch is the right one.
    if (!lists.latest) return requested;
    return mergedLists().some((list) => list.id === requested)
      ? requested
      : null;
  });
  const allLists = () => !selectedListId();

  const selectedList = createMemo(
    () => mergedLists().find((list) => list.id === selectedListId()) ?? null,
  );

  // Optimistic edits made while a fetch is in flight would be overwritten by
  // its older rows, so such a result keeps the local rows instead. Every edit
  // is followed by a refresh once its write lands, which reconciles them.
  let localEdits = 0;
  let editedListId: string | null = null;
  const [tasks, { mutate }] = createResource<
    TaskItem[],
    { listId: string | null; refresh: number; closed: boolean }
  >(
    () => ({
      listId: selectedListId(),
      refresh: tasksNonce(),
      closed: allLists() && searchParams.closed === "1",
    }),
    async (source, info) => {
      const editsAtStart = localEdits;
      const rows = await fetchTaskTree(source);
      const editedMeanwhile =
        localEdits !== editsAtStart && editedListId === source.listId;
      if (editedMeanwhile && info.value) {
        console.debug("[tasks] kept local rows over a stale fetch");
        return info.value;
      }
      // The all-lists fetch leaves out closed tasks, so a task finished during
      // this visit keeps its local row instead of dropping out under the user.
      if (!source.listId && info.value) {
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
    editedListId = selectedListId();
    mutate(update);
  };

  const taskItems = createMemo<TaskItem[]>(() => tasks.latest ?? []);
  const tasksById = createMemo(
    () => new Map(taskItems().map((task) => [task.id, task])),
  );
  const children = createMemo(() => groupChildren(taskItems()));
  const hasOpen = createMemo(() => buildOpenIndex(children()));

  // The all-lists view holds only open tasks, so it has no done section.
  const showDone = () => !allLists() && searchParams.done === "1";
  const setShowDone = (value: boolean) => {
    setRecentlyDone(new Set<string>());
    setSearchParams({ done: value ? "1" : undefined }, { replace: true });
  };

  // All lists only: tasks closed in the last 14 days, newest first, below Later.
  const showClosed = () => allLists() && searchParams.closed === "1";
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

  const dueFilter = (): DueFilter | null =>
    searchParams.due === "overdue" || searchParams.due === "today"
      ? searchParams.due
      : null;
  const toggleDueFilter = (filter: DueFilter) =>
    setSearchParams(
      { due: dueFilter() === filter ? undefined : filter },
      { replace: true },
    );

  const tagFilter = () =>
    typeof searchParams.tag === "string" ? searchParams.tag : null;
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

  const visibleChildIds = (parentTaskId: string | null) => {
    const rows = children().get(parentTaskId) ?? [];
    if (parentTaskId === null) {
      return rows.filter(isVisibleInActive).map((task) => task.id);
    }
    return rows
      .filter((task) => showDone() || isVisibleInActive(task))
      .map((task) => task.id);
  };

  /** Every task of the list, parents before their subtasks. */
  const inTreeOrder = createMemo(() => {
    const ordered: TaskItem[] = [];
    const walk = (parentTaskId: string | null) => {
      for (const task of children().get(parentTaskId) ?? []) {
        ordered.push(task);
        walk(task.id);
      }
    };
    walk(null);
    return ordered;
  });

  const isHiddenDone = (task: TaskItem) =>
    isDoneStatus(task.status) && !recentlyDone().has(task.id);

  /**
   * Every list: open tasks, subtasks included, flat in the Now order. A task
   * finished during this visit keeps its place until the view changes.
   */
  const ranked = createMemo(() => {
    if (!allLists()) return null;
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
    const sorted = sortNow(rows, today);
    return {
      now: sorted.filter((task) => isNow(task, today)).map((task) => task.id),
      later: sorted
        .filter((task) => !isNow(task, today))
        .map((task) => task.id),
    };
  });
  const nowIds = createMemo(() => ranked()?.now ?? []);
  const laterIds = createMemo(() => ranked()?.later ?? []);

  /** Top-level rows of the active tree. A filter makes it a flat list. */
  const rootIds = createMemo(() => {
    const flat = ranked();
    if (flat) return [...flat.now, ...flat.later];
    const due = dueFilter();
    if (!due && !tagFilter()) return visibleChildIds(null);
    const rows = inTreeOrder().filter(
      (task) =>
        matchesTag(task) &&
        (due ? matchesDueFilter(task, due, todayKey()) : !isHiddenDone(task)),
    );
    if (due)
      rows.sort((a, b) => (a.dueDate ?? "").localeCompare(b.dueDate ?? ""));
    return rows.map((task) => task.id);
  });

  const doneRootIds = createMemo(() => {
    if (allLists()) return [];
    const rows = tagFilter()
      ? inTreeOrder().filter((task) => matchesTag(task) && isHiddenDone(task))
      : (children().get(null) ?? []).filter((task) => !isVisibleInActive(task));
    return rows.map((task) => task.id);
  });

  const filteredRootIds = createMemo(
    () =>
      new Set(
        allLists() || dueFilter() || tagFilter()
          ? [...rootIds(), ...doneRootIds(), ...closedIds()]
          : [],
      ),
  );
  /**
   * Subtasks the tree nests under a row. A task that a filter already lists at
   * the top level does not show again below its parent.
   */
  const treeChildIds = (parentTaskId: string) => {
    const flat = filteredRootIds();
    return visibleChildIds(parentTaskId).filter((id) => !flat.has(id));
  };

  const hiddenDoneCount = createMemo(() =>
    allLists()
      ? 0
      : taskItems().filter((task) => matchesTag(task) && isHiddenDone(task))
          .length,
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

  /** Narrows the view to one list, or shows every list for null. */
  const selectList = (listId: string | null) => {
    setRecentlyDone(new Set<string>());
    setSearchParams(
      { list: listId ?? undefined, due: undefined, tag: undefined },
      { replace: true },
    );
  };

  const markRecentlyDone = (taskId: string) =>
    setRecentlyDone((current) => new Set(current).add(taskId));

  const refreshLists = () => setListsNonce((value) => value + 1);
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
    refreshLists();
    refreshTasks();
  };
  useAppChanges("tasks", refreshFromRemote);
  onCleanup(() => clearTimeout(deferred));

  return {
    lists,
    mergedLists,
    mutateLists,
    selectedListId,
    selectedList,
    allLists,
    nowIds,
    laterIds,
    tasks,
    taskItems,
    tasksById,
    children,
    mutateTasks,
    showDone,
    setShowDone,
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
    doneRootIds,
    hiddenDoneCount,
    progress,
    selectList,
    markRecentlyDone,
    refreshLists,
    refreshTasks,
    noteLocalWrite,
  };
};

export type TaskData = ReturnType<typeof createTaskData>;

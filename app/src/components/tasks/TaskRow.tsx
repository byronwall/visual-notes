import { useNavigate } from "@solidjs/router";
import { startPathwayFromTask } from "~/services/pathways/pathways.actions";
import { useToasts } from "~/components/Toast";
import { ChevronRightIcon } from "lucide-solid";
import { createEffect, createMemo, createSignal, Show } from "solid-js";
import { css } from "styled-system/css";
import type { TaskItem } from "~/services/tasks/tasks.service";
import { TaskRowMenu, type TaskRowMenuHandle } from "./TaskRowMenu";
import { TaskRowMeta } from "./TaskRowMeta";
import { TaskRowTitle } from "./TaskRowTitle";
import {
  STATUS_META,
  TaskStatusIcon,
  statusColorClass,
} from "./TaskStatusIcon";

import { handleRowKeyDown } from "./taskRowKeys";
import { useTaskTree, type DropKind } from "./TaskTreeContext";
import { createRowSwipe } from "./createRowSwipe";
import { rowSwipeClass, TaskRowSwipeBack } from "./TaskRowSwipeBack";
import { usesTaskSheet } from "./taskTouch";

type Props = {
  task: TaskItem;
  hasChildren: boolean;
  childProgress: { done: number; total: number };
};

export const rowClass = css({
  position: "relative",
  display: "flex",
  alignItems: "flex-start",
  gap: "1",
  pl: { base: "0", md: "1" },
  pr: { base: "0", md: "1" },
  py: { base: "0", md: "1" },
  borderRadius: "l2",
  minH: { base: "11", md: "8" },
  outline: "none",
  // Below md, a swipe moves the row, and a vertical drag still scrolls the list.
  touchAction: { base: "pan-y", md: "auto" },
  transitionProperty: "background-color, opacity, transform",
  transitionDuration: "fast",
  _hover: { bg: "bg.hover" },
  md: { "&[data-selected=true]": { bg: "bg.selected" } },
  "&[data-swiping=true]": { bg: "bg.default", transitionDuration: "0s" },
  _focusVisible: { boxShadow: "inset 0 0 0 2px token(colors.border.focus)" },
  "&[data-dragging=true]": { opacity: 0.4 },
  "&[data-drop=inside]": {
    bg: "gray.a4",
    boxShadow: "inset 0 0 0 1px token(colors.gray.a9)",
  },
  "&[data-drop=before]": { boxShadow: "inset 0 2px 0 0 token(colors.gray.11)" },
  "&[data-drop=after]": { boxShadow: "inset 0 -2px 0 0 token(colors.gray.11)" },
  "& [data-reveal]": {
    opacity: 0,
    transitionProperty: "opacity",
    transitionDuration: "fast",
  },
  "&:hover [data-reveal], &[data-selected=true] [data-reveal], & [data-reveal]:focus-visible, & [data-reveal][data-state=open]":
    { opacity: 1 },
  "@media (hover: none)": { "& [data-reveal]": { opacity: 1 } },
  "@media (pointer: coarse)": { minH: "11" },
  "&[data-flash=true]": { animation: "taskRowFlash 900ms ease-out" },
  "@media (prefers-reduced-motion: reduce)": {
    "&[data-flash=true]": { animation: "none" },
  },
});

const iconButtonClass = css({
  flexShrink: 0,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  w: "6",
  h: "6",
  borderRadius: "l2",
  cursor: "pointer",
  transitionProperty: "background-color, color, transform",
  transitionDuration: "fast",
  _hover: { bg: "gray.a4" },
  _active: { transform: "scale(0.9)" },
  _disabled: { cursor: "default", bg: "transparent", transform: "none" },
  _focusVisible: {
    outline: "2px solid token(colors.border.focus)",
    outlineOffset: "-2px",
  },
  "@media (prefers-reduced-motion: reduce)": { _active: { transform: "none" } },
});

// Phone rows: status first, a due and time rail on the right, then the chevron.
const statusButtonClass = css({
  "@media (pointer: coarse), (max-width: 47.99em)": { w: "9", h: "11" },
});

const chevronClass = css({
  order: { base: 3, md: 0 },
  w: { base: "9", md: "6" },
  h: { base: "11", md: "6" },
  _disabled: { display: { base: "none", md: "inline-flex" } },
  color: "fg.subtle",
  "& svg": { transitionProperty: "transform", transitionDuration: "fast" },
  "&[data-expanded=true] svg": { transform: "rotate(90deg)" },
});

// The title, then one metadata line. An editor taller than the title hangs over
// the rows below on a panel, and the line moves down with it, out of the flow.
const contentClass = css({
  position: "relative",
  flex: "1",
  minW: "0",
  display: "flex",
  flexDirection: "column",
  justifyContent: "center",
  minH: { base: "11", md: "auto" },
  py: { base: "1", md: "0" },
  "&[data-grown]::before": {
    content: '""',
    position: "absolute",
    zIndex: 1,
    insetX: "-1",
    top: "-1",
    bottom: "calc(-1 * token(spacing.1) - var(--grow))",
    bg: "bg.default",
    borderRadius: "l2",
    boxShadow: "lg",
  },
  "&[data-grown] > [data-part=meta]": {
    position: "relative",
    zIndex: 2,
    transform: "translateY(var(--grow))",
  },
});

const dropKindFromPointer = (
  event: DragEvent,
  element: HTMLElement,
): DropKind => {
  const rect = element.getBoundingClientRect();
  const offset = (event.clientY - rect.top) / Math.max(rect.height, 1);
  if (offset < 0.3) return "before";
  if (offset > 0.7) return "after";
  return "inside";
};

export const TaskRow = (props: Props) => {
  const ctx = useTaskTree();
  const navigate = useNavigate();
  const toasts = useToasts();
  let menu: TaskRowMenuHandle | undefined;
  let rowRef: HTMLDivElement | undefined;

  const edit = createMemo(() => {
    const state = ctx.inlineEdit();
    return state?.taskId === props.task.id ? state : null;
  });
  const isEditing = () => edit() !== null;
  const [grow, setGrow] = createSignal(0);
  const isActive = () => ctx.activeTaskId() === props.task.id;
  const expanded = () => ctx.expandedIds().has(props.task.id);
  const dropKind = () => {
    const drop = ctx.activeDrop();
    return drop?.taskId === props.task.id ? drop.kind : undefined;
  };

  createEffect(() => {
    if (ctx.focusTaskId() !== props.task.id || !rowRef) return;
    queueMicrotask(() => {
      rowRef?.focus({ preventScroll: false });
      rowRef?.scrollIntoView({ block: "nearest" });
      ctx.focusSettled(props.task.id);
    });
  });

  const [flash, setFlash] = createSignal(false);
  createEffect(() => {
    if (ctx.revealTaskId() !== props.task.id || !rowRef) return;
    queueMicrotask(() => {
      rowRef?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      setFlash(true);
      setTimeout(() => setFlash(false), 900);
      ctx.revealSettled(props.task.id);
    });
  });

  const swipe = createRowSwipe({
    onRight: () => ctx.finishTask(props.task),
    onLeft: () => ctx.snoozeTask(props.task),
  });

  const readDraggedId = (event: DragEvent) =>
    event.dataTransfer?.getData("text/plain")?.trim() || null;

  return (
    <div class={rowSwipeClass} data-editing={isEditing() ? "true" : undefined}>
      <TaskRowSwipeBack dx={swipe.dx()} armed={swipe.armed()} />
      <div
        ref={rowRef}
        class={rowClass}
        style={
          swipe.dx() !== 0
            ? { transform: `translateX(${swipe.dx()}px)` }
            : undefined
        }
        data-swiping={swipe.dx() !== 0 ? "true" : undefined}
        onPointerDown={swipe.onPointerDown}
        onPointerMove={swipe.onPointerMove}
        onPointerUp={swipe.onPointerUp}
        onPointerCancel={swipe.onPointerCancel}
        role="treeitem"
        aria-selected={isActive()}
        aria-expanded={props.hasChildren ? expanded() : undefined}
        data-testid={`task-row-${props.task.id}`}
        data-selected={isActive() ? "true" : "false"}
        data-dragging={
          ctx.draggingTaskId() === props.task.id ? "true" : undefined
        }
        data-drop={dropKind() ?? "none"}
        tabIndex={ctx.tabStopId() === props.task.id ? 0 : -1}
        data-flash={flash() ? "true" : undefined}
        draggable={!isEditing() && ctx.canReorder()}
        onFocus={() => ctx.activate(props.task.id)}
        onClick={() => {
          if (swipe.consumeClick()) return;
          ctx.activate(props.task.id);
          if (usesTaskSheet()) ctx.openSheet(props.task);
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          handleRowKeyDown(event, props.task, ctx);
        }}
        onContextMenu={(event) => {
          // Links and the title field keep the browser's menu, and touch
          // screens keep their long press.
          if (usesTaskSheet()) return;
          // Events from the portalled menu and hover card bubble here too.
          const target = event.target as Element;
          if (!event.currentTarget.contains(target)) return;
          if (target.closest("a, textarea")) return;
          event.preventDefault();
          ctx.activate(props.task.id);
          menu?.openAt(event.clientX, event.clientY);
        }}
        onDragStart={(event) => {
          event.dataTransfer?.setData("text/plain", props.task.id);
          if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
          ctx.dragStart(props.task.id);
        }}
        onDragEnd={() => ctx.dragEnd()}
        onDragOver={(event) => {
          if (!ctx.draggingTaskId() || ctx.draggingTaskId() === props.task.id)
            return;
          event.preventDefault();
          ctx.dragOver(
            props.task.id,
            dropKindFromPointer(event, event.currentTarget),
          );
        }}
        onDrop={(event) => {
          event.preventDefault();
          ctx.drop(
            props.task.id,
            dropKindFromPointer(event, event.currentTarget),
            readDraggedId(event),
          );
        }}
      >
        <button
          type="button"
          class={`${iconButtonClass} ${chevronClass}`}
          data-expanded={expanded() ? "true" : "false"}
          data-testid={`task-toggle-${props.task.id}`}
          tabIndex={-1}
          disabled={!props.hasChildren}
          aria-label={expanded() ? "Collapse subtasks" : "Expand subtasks"}
          onClick={(event) => {
            event.stopPropagation();
            if (props.hasChildren) ctx.toggleExpanded(props.task.id);
          }}
        >
          <Show when={props.hasChildren}>
            <ChevronRightIcon size={14} />
          </Show>
        </button>

        <button
          type="button"
          class={`${iconButtonClass} ${statusButtonClass} ${statusColorClass}`}
          data-status={props.task.status}
          data-testid={`task-status-${props.task.id}`}
          tabIndex={-1}
          aria-label={
            props.task.status === "complete"
              ? `Mark "${props.task.title}" not done`
              : `Mark "${props.task.title}" done`
          }
          title={STATUS_META[props.task.status].label}
          onClick={(event) => {
            event.stopPropagation();
            ctx.activate(props.task.id);
            if (usesTaskSheet()) ctx.finishTask(props.task);
            else ctx.toggleStatus(props.task, "complete");
          }}
        >
          <TaskStatusIcon status={props.task.status} />
        </button>

        <div
          class={contentClass}
          style={{ "--grow": `${grow()}px` }}
          data-grown={grow() > 0 ? "" : undefined}
        >
          <TaskRowTitle task={props.task} edit={edit()} onGrow={setGrow} />
          <TaskRowMeta
            task={props.task}
            todayKey={ctx.todayKey()}
            childProgress={props.childProgress}
            error={edit()?.error ?? null}
          />
        </div>

        <TaskRowMenu
          ref={(handle) => (menu = handle)}
          class={css({
            display: { base: "none", md: "inline-flex" },
            flexShrink: 0,
            mt: "0.5",
          })}
          taskLabel={props.task.title}
          status={props.task.status}
          onStatus={(status) => ctx.setStatus(props.task, status)}
          onEditDetails={() => ctx.openDetails(props.task)}
          onAddSubtask={() => ctx.addSubtask(props.task)}
          onMapOut={async () => {
            try {
              const p = await startPathwayFromTask(props.task.id);
              navigate(`/pathways/${p.id}${p.created ? "?draft=1" : ""}`);
            } catch (err) {
              console.error("[pathways] map this out failed", err);
              toasts.show({
                title: "Could not open a pathway",
                message: (err as Error)?.message ?? "",
                type: "error",
              });
            }
          }}
          onDelete={() => ctx.deleteTask(props.task)}
          otherLists={ctx.otherLists(props.task)}
          onMoveToList={(listId) => ctx.moveToList(props.task, listId)}
        />
      </div>
    </div>
  );
};

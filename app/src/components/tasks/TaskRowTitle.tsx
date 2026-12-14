import {
  createEffect,
  createSignal,
  createUniqueId,
  onCleanup,
  Show,
} from "solid-js";
import { Portal } from "solid-js/web";
import { css } from "styled-system/css";
import * as HoverCard from "~/components/ui/hover-card";
import type { TaskItem } from "~/services/tasks/tasks.service";
import { isDoneStatus } from "./taskFormat";
import { TaskMarkdownPreview } from "./TaskMarkdownPreview";
import { handleMoveKey } from "./taskRowKeys";
import { TaskTitleEditor } from "./TaskTitleEditor";
import { usesTaskSheet } from "./taskTouch";
import { useTaskTree } from "./TaskTreeContext";

type Props = {
  task: TaskItem;
  edit: { value: string; saving: boolean } | null;
  /** How far the editor hangs below the title, in pixels. */
  onGrow: (px: number) => void;
};

const OPEN_DELAY_MS = 250;
const CLOSE_DELAY_MS = 150;

const cellClass = css({ position: "relative", minW: "0" });

// Shared by the preview and the editor, so editing does not move a line.
const titleClass = css({
  // A margin, not padding: a clamped third line would show through padding.
  my: { base: "0", md: "0.5" },
  fontSize: { base: "md", md: "sm" },
  lineHeight: { base: "1.375rem", md: "1.25rem" },
  color: "fg.default",
  cursor: "text",
  overflowWrap: "anywhere",
  transitionProperty: "color",
  transitionDuration: "fast",
  "& p": { m: "0" },
  "&[data-done=true]": { color: "fg.muted" },
  "&[data-status=cancelled]": { textDecoration: "line-through" },
});

const clampClass = css({
  lineClamp: 2,
  "&[data-editing=true]": { visibility: "hidden" },
});

const fullClass = css({
  overflowWrap: "anywhere",
  lineHeight: "1.375rem",
  "& p": { m: "0" },
});

const cardNotesClass = css({
  mt: "2",
  pt: "2",
  borderTopWidth: "1px",
  borderTopColor: "border",
  fontSize: "sm",
  lineHeight: "1.25rem",
  color: "fg.muted",
  overflowWrap: "anywhere",
  "& p, & ul, & ol": { m: "0" },
  "& > * + *": { mt: "1.5" },
  "& ul, & ol": { pl: "5" },
});

/**
 * A task's title, at most two lines. On hover, a card shows a longer title
 * whole and the task's notes; the editor shows the title whole over the rows
 * below without moving them.
 */
export const TaskRowTitle = (props: Props) => {
  const ctx = useTaskTree();
  const triggerId = `task-title-${createUniqueId()}`;

  // The hover card mounts on first hover of a clamped title, not once per row.
  const [armed, setArmed] = createSignal(false);
  const [open, setOpen] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hold = () => clearTimeout(timer);
  const schedule = (next: boolean) => {
    hold();
    timer = setTimeout(
      () => setOpen(next),
      next ? OPEN_DELAY_MS : CLOSE_DELAY_MS,
    );
  };
  const close = () => {
    hold();
    setOpen(false);
  };
  createEffect(() => {
    if (props.edit) close();
  });
  onCleanup(hold);

  return (
    <div class={cellClass}>
      <TaskMarkdownPreview
        id={triggerId}
        class={`${titleClass} ${clampClass}`}
        data-done={isDoneStatus(props.task.status) ? "true" : "false"}
        data-status={props.task.status}
        data-editing={props.edit ? "true" : undefined}
        markdown={props.task.title}
        onPointerEnter={(event: PointerEvent) => {
          const title = event.currentTarget as HTMLElement;
          if (event.pointerType !== "mouse" || props.edit) return;
          const clamped = title.scrollHeight > title.clientHeight + 1;
          if (!clamped && !props.task.notes && !props.task.closingNote) return;
          setArmed(true);
          schedule(true);
        }}
        onPointerLeave={() => schedule(false)}
        onContextMenu={close}
        onClick={() => {
          close();
          ctx.activate(props.task.id);
          if (usesTaskSheet()) ctx.openSheet(props.task);
          else ctx.openInlineEdit(props.task);
        }}
      />

      <Show when={props.edit}>
        {(state) => (
          <TaskTitleEditor
            class={titleClass}
            value={state().value}
            disabled={state().saving}
            testId={`task-inline-input-${props.task.id}`}
            onGrow={props.onGrow}
            onInput={(value) => ctx.inlineEditChange(value)}
            onBlur={() => {
              // Read the prop, not the Show accessor: blur also fires on unmount.
              if (props.edit && !props.edit.saving) ctx.inlineEditSubmit();
            }}
            onKeyDown={(event) => {
              if (handleMoveKey(event, props.task, ctx)) return;
              if (event.isComposing) return;
              if (event.key === "Enter" && !event.shiftKey) {
                ctx.inlineEditSubmit();
              } else if (event.key === "Escape") {
                event.preventDefault();
                ctx.inlineEditCancel();
              }
            }}
          />
        )}
      </Show>

      <Show when={armed()}>
        <HoverCard.Root
          ids={{ trigger: triggerId }}
          open={open()}
          onOpenChange={(details) => setOpen(details.open)}
          // Above the title, so the card does not cover this row's chips.
          positioning={{
            placement: "top-start",
            offset: { mainAxis: 4 },
            strategy: "fixed",
          }}
        >
          <Portal>
            <HoverCard.Positioner>
              <HoverCard.Content
                maxW="28rem"
                maxH="50vh"
                overflowY="auto"
                data-testid={`task-full-${props.task.id}`}
                onPointerEnter={hold}
                onPointerLeave={() => schedule(false)}
              >
                <TaskMarkdownPreview
                  class={fullClass}
                  markdown={props.task.title}
                  onClick={() => {}}
                />
                <Show when={isDoneStatus(props.task.status) && props.task.closingNote}>
                  {(note) => (
                    <p
                      class={cardNotesClass}
                      data-testid={`task-closing-note-${props.task.id}`}
                    >
                      Closed: {note()}
                    </p>
                  )}
                </Show>
                <Show when={props.task.notes}>
                  {(notes) => (
                    <TaskMarkdownPreview
                      class={cardNotesClass}
                      markdown={notes()}
                      data-testid={`task-notes-${props.task.id}`}
                      onClick={() => {}}
                    />
                  )}
                </Show>
              </HoverCard.Content>
            </HoverCard.Positioner>
          </Portal>
        </HoverCard.Root>
      </Show>
    </div>
  );
};

import { A } from "@solidjs/router";
import { For, Show } from "solid-js";
import { css } from "styled-system/css";
import type { TaskItem } from "~/services/tasks/tasks.service";
import { formatDue, formatDuration, isDoneStatus } from "./taskFormat";
import { useTaskTree } from "./TaskTreeContext";

type Props = {
  task: TaskItem;
  todayKey: string;
  childProgress: { done: number; total: number };
  error: string | null;
};

const linkClass = css({
  maxW: "16rem",
  truncate: true,
  color: "fg.link",
  _hover: { color: "fg.linkHover" },
});

const tagClass = css({
  position: "relative",
  maxW: "full",
  truncate: true,
  borderRadius: "l1",
  color: "fg.subtle",
  cursor: "pointer",
  // A taller tap target that does not change the line's height.
  _after: { content: '""', position: "absolute", insetX: "0", insetY: "-1" },
  _hover: { color: "fg.link" },
  "&[aria-pressed=true]": { bg: "bg.selected", color: "fg.selected" },
  _focusVisible: { outline: "2px solid token(colors.border.focus)" },
});

// The line under the title. The row's grid owns the columns: tags and links,
// then a due slot and a time slot that line up from row to row.
const cellClass = css({
  gridRow: "2",
  minW: "0",
  fontSize: "xs",
  lineHeight: { base: "1rem", md: "1.25rem" },
  color: "fg.muted",
  fontVariantNumeric: "tabular-nums",
  _empty: { display: "none" },
});

const subLineClass = css({
  display: "flex",
  flexWrap: "wrap",
  alignItems: "baseline",
  columnGap: { base: "2", md: "3" },
  // Tags take the slots that this row leaves empty.
  gridColumn: "1 / -1",
  "&[data-before=due]": { gridColumn: "1" },
  "&[data-before=time]": { gridColumn: "1 / 3" },
});

const dueClass = css({
  gridColumn: "2",
  textAlign: "right",
  whiteSpace: "nowrap",
  "&[data-tone=overdue]": { color: "red.11", fontWeight: "medium" },
  "&[data-tone=today]": { color: "amber.11", fontWeight: "medium" },
  "&[data-tone=done]": { color: "fg.subtle" },
});

const durationClass = css({
  gridColumn: "3",
  textAlign: "right",
  whiteSpace: "nowrap",
  color: "fg.subtle",
});

const errorClass = css({
  gridColumn: "1 / -1",
  gridRow: "3",
  fontSize: "xs",
  color: "red.11",
});

export const TaskRowMeta = (props: Props) => {
  const ctx = useTaskTree();
  const due = () =>
    props.task.dueDate
      ? formatDue(
          props.task.dueDate,
          props.todayKey,
          isDoneStatus(props.task.status),
        )
      : null;
  return (
    <>
      <Show
        when={
          props.childProgress.total > 0 ||
          props.task.tags.length > 0 ||
          props.task.pathways?.length ||
          props.task.source
        }
      >
        <span
          class={`${cellClass} ${subLineClass}`}
          data-before={
            due() ? "due" : props.task.durationMinutes ? "time" : undefined
          }
        >
          <Show when={props.childProgress.total > 0}>
            <span
              title={`${props.childProgress.done} of ${props.childProgress.total} subtasks done`}
              data-testid={`task-progress-${props.task.id}`}
            >
              {props.childProgress.done}/{props.childProgress.total}
            </span>
          </Show>
          <For each={props.task.tags}>
            {(tag) => (
              <button
                type="button"
                class={tagClass}
                aria-pressed={ctx.isFilterTag(tag)}
                title={
                  ctx.isFilterTag(tag)
                    ? "Clear this filter"
                    : `Show only #${tag}`
                }
                onClick={(event) => {
                  event.stopPropagation();
                  ctx.toggleTagFilter(tag);
                }}
                // Keep Enter and Space here; the page maps them to the row.
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ")
                    event.stopPropagation();
                }}
              >
                #{tag}
              </button>
            )}
          </For>
          {/* Exported from a pathway: a way back to the map's Next steps. */}
          <For each={props.task.pathways}>
            {(p) => (
              <A
                class={linkClass}
                href={`/pathways/${p.id}?view=next`}
                onClick={(e) => e.stopPropagation()}
              >
                ↳ {p.title}
              </A>
            )}
          </For>
          <Show when={props.task.source}>
            {(source) => (
              <A
                href={`/docs/${source().docId}${source().blockId ? `#b-${source().blockId}` : ""}`}
                class={linkClass}
                title="Open the note this task was written in"
                onClick={(event) => event.stopPropagation()}
              >
                ↗ {source().title}
              </A>
            )}
          </Show>
        </span>
      </Show>
      <span
        class={`${cellClass} ${dueClass}`}
        data-tone={due()?.tone}
        title={due()?.absolute}
        data-testid={`task-due-${props.task.id}`}
      >
        {due()?.label ?? ""}
      </span>
      <span class={`${cellClass} ${durationClass}`}>
        {props.task.durationMinutes
          ? formatDuration(props.task.durationMinutes)
          : ""}
      </span>
      <Show when={props.error}>
        {(error) => <span class={errorClass}>{error()}</span>}
      </Show>
    </>
  );
};

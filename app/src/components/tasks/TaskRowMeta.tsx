import { A } from "@solidjs/router";
import { TextIcon } from "lucide-solid";
import { For, Show } from "solid-js";
import { css } from "styled-system/css";
import type { TaskItem } from "~/services/tasks/tasks.service";
import {
  formatDue,
  formatDuration,
  isDoneStatus,
  taskLinks,
} from "./taskFormat";
import { useTaskTree } from "./TaskTreeContext";

// Enter and Space act on the chip or tag, not on the row behind it.
const keepKeys = (event: KeyboardEvent) => {
  if (event.key === "Enter" || event.key === " ") event.stopPropagation();
};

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
  // A taller tap target that does not change the line's height. On a phone
  // the box itself is 24px tall (padding, cancelled by a negative margin).
  py: { base: "0.5", md: "0" },
  my: { base: "-0.5", md: "0" },
  minW: { base: "6", md: "0" },
  _after: { content: '""', position: "absolute", insetX: "0", insetY: "-1" },
  _hover: { color: "fg.link" },
  "&[aria-pressed=true]": { bg: "bg.selected", color: "fg.selected" },
  _focusVisible: { outline: "2px solid token(colors.border.focus)" },
});

// The line under the title: due, tags, estimate, links. It wraps only when a
// narrow screen cannot hold them all.
const lineClass = css({
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  columnGap: { base: "2", md: "3" },
  minW: "0",
  fontSize: "xs",
  lineHeight: "1.25rem",
  color: "fg.muted",
  fontVariantNumeric: "tabular-nums",
});

const chipClass = css({
  position: "relative",
  px: "1.5",
  borderWidth: "1px",
  borderColor: "border",
  borderRadius: "l1",
  lineHeight: "1rem",
  whiteSpace: "nowrap",
  _after: { content: '""', position: "absolute", insetX: "0", insetY: "-1" },
  _hover: { color: "fg.link", borderColor: "currentColor" },
  _focusVisible: { outline: "2px solid token(colors.border.focus)" },
});

const dueClass = css({
  whiteSpace: "nowrap",
  "&[data-tone=overdue]": { color: "red.11", fontWeight: "medium" },
  "&[data-tone=today]": { color: "amber.11", fontWeight: "medium" },
  "&[data-tone=done]": { color: "fg.subtle" },
});

const durationClass = css({ whiteSpace: "nowrap", color: "fg.subtle" });

const importanceClass = css({
  whiteSpace: "nowrap",
  fontWeight: "semibold",
  color: "fg.default",
  "&[data-importance=urgent]": { color: "red.11" },
});

const notesMarkClass = css({
  display: "inline-flex",
  color: "fg.subtle",
});

const errorClass = css({ fontSize: "xs", color: "red.11" });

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
  const links = () => taskLinks(props.task.meta);
  return (
    <>
      <Show
        when={
          props.task.importance !== "normal" ||
          ctx.listChip(props.task) ||
          props.task.notes ||
          due() ||
          props.task.durationMinutes ||
          props.childProgress.total > 0 ||
          props.task.tags.length > 0 ||
          links().length > 0 ||
          props.task.pathways?.length ||
          props.task.source
        }
      >
        <span class={lineClass} data-part="meta">
          <Show when={props.task.importance !== "normal"}>
            <span
              class={importanceClass}
              data-importance={props.task.importance}
              data-testid={`task-importance-${props.task.id}`}
            >
              {props.task.importance}
            </span>
          </Show>
          <Show when={due()}>
            {(info) => (
              <span
                class={dueClass}
                data-tone={info().tone}
                title={info().absolute}
                data-testid={`task-due-${props.task.id}`}
              >
                {info().label}
              </span>
            )}
          </Show>
          <Show when={props.childProgress.total > 0}>
            <span
              title={`${props.childProgress.done} of ${props.childProgress.total} subtasks done`}
              data-testid={`task-progress-${props.task.id}`}
            >
              {props.childProgress.done}/{props.childProgress.total}
            </span>
          </Show>
          <Show when={ctx.listChip(props.task)}>
            {(list) => (
              <button
                type="button"
                class={tagClass}
                title={`Show only ${list().name}`}
                data-testid={`task-list-chip-${props.task.id}`}
                onClick={(event) => {
                  event.stopPropagation();
                  ctx.filterList(list().id);
                }}
                onKeyDown={keepKeys}
              >
                {list().name}
              </button>
            )}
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
                onKeyDown={keepKeys}
              >
                #{tag}
              </button>
            )}
          </For>
          <Show when={props.task.durationMinutes}>
            {(minutes) => (
              <span class={durationClass}>{formatDuration(minutes())}</span>
            )}
          </Show>
          <For each={links()}>
            {(link) => (
              <a
                class={chipClass}
                href={link.href}
                // Web pages open beside the list; mail links hand off in place.
                target={/^http/i.test(link.href) ? "_blank" : undefined}
                rel="noopener noreferrer"
                title={link.href}
                onClick={(event) => event.stopPropagation()}
                onKeyDown={keepKeys}
              >
                {link.label}
              </a>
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
          <Show when={props.task.notes}>
            <span
              class={notesMarkClass}
              title="Has notes: hover the title, or tap it on a phone"
              aria-label="Has notes"
              role="img"
            >
              <TextIcon size={12} />
            </span>
          </Show>
        </span>
      </Show>
      <Show when={props.error}>
        {(error) => <span class={errorClass}>{error()}</span>}
      </Show>
    </>
  );
};

import { A } from "@solidjs/router";
import { PencilIcon } from "lucide-solid";
import { For } from "solid-js";
import { css } from "styled-system/css";
import { IconButton } from "~/components/ui/icon-button";
import type { TaskLabel } from "~/services/tasks/tasks.service";
import { TaskGroupByControl } from "./TaskGroupByControl";
import type { TaskGroupBy } from "./taskGroups";

type Props = {
  labels: TaskLabel[];
  /** Open tasks per label name. */
  counts: Map<string, number>;
  /** Every open task. */
  total: number;
  /** The label the view is narrowed to, or null for every task. */
  selected: string | null;
  /** Touch layout for the phone popover: tall rows. */
  touch?: boolean;
  onSelect: (label: string | null) => void;
  onEdit: () => void;
  groupBy: TaskGroupBy;
  onGroupBy: (by: TaskGroupBy) => void;
};

const noteTasksLinkClass = css({
  display: "block",
  px: "2.5",
  py: "1",
  fontSize: "xs",
  color: "fg.link",
  textDecorationLine: "none",
  borderRadius: "l2",
  _hover: { bg: "bg.hover" },
  "&[data-touch=true]": { py: "2.5", fontSize: "sm" },
});

const itemsClass = css({
  display: "flex",
  flexDirection: "column",
  gap: "0.5",
  overflowY: "auto",
  minH: "0",
});

const itemClass = css({
  display: "flex",
  alignItems: "flex-start",
  gap: "2",
  minH: "8",
  // In the scrolling column, shrinking would clip wrapped names into the next row.
  flexShrink: 0,
  maxW: "full",
  pl: "2.5",
  pr: "2",
  py: "1",
  borderRadius: "l2",
  fontSize: "sm",
  lineHeight: "1.5rem",
  color: "fg.muted",
  cursor: "pointer",
  userSelect: "none",
  transitionProperty: "background-color, color",
  transitionDuration: "fast",
  _hover: { bg: "bg.hover", color: "fg.default" },
  "&[data-selected=true]": {
    bg: "bg.selected",
    color: "fg.selected",
    fontWeight: "medium",
  },
  _focusVisible: {
    outline: "2px solid token(colors.border.focus)",
    outlineOffset: "-2px",
  },
  "&[data-touch=true]": {
    alignItems: "center",
    minH: "11",
    py: "0",
    fontSize: "md",
  },
});

const countClass = css({
  ml: "auto",
  minW: "5",
  textAlign: "right",
  fontSize: "xs",
  fontWeight: "normal",
  color: "fg.subtle",
  fontVariantNumeric: "tabular-nums",
});

/** "All tasks" and each label with its open count: one click filters. */
export const TaskLabelPanel = (props: Props) => {
  const touch = () => (props.touch ? "true" : "false");
  const shown = (count: number | undefined) => (count ? count : "");

  const item = (
    label: string | null,
    name: string,
    count: number | undefined,
    title?: string,
  ) => {
    const selected = () => props.selected === label;
    const testId = label ?? "all";
    return (
      <div
        class={itemClass}
        role="button"
        tabIndex={0}
        title={title || undefined}
        aria-current={selected() ? "page" : undefined}
        data-selected={selected() ? "true" : "false"}
        data-touch={touch()}
        data-testid={`task-label-item-${testId}`}
        onClick={() => props.onSelect(label)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            props.onSelect(label);
          }
        }}
      >
        <span class={css({ minW: "0", overflowWrap: "anywhere" })}>{name}</span>
        <span class={countClass} data-testid={`task-label-count-${testId}`}>
          {shown(count)}
        </span>
      </div>
    );
  };

  return (
    <div
      class={css({
        display: "flex",
        flexDirection: "column",
        gap: "1",
        minH: "0",
      })}
    >
      <TaskGroupByControl
        value={props.groupBy}
        onChange={props.onGroupBy}
        touch={props.touch}
      />
      <div
        class={css({
          display: "flex",
          alignItems: "center",
          h: "8",
          pl: "2.5",
        })}
      >
        <span
          class={css({
            fontSize: "xs",
            fontWeight: "medium",
            color: "fg.subtle",
            textTransform: "uppercase",
            letterSpacing: "wider",
          })}
        >
          Labels
        </span>
        <IconButton
          size={props.touch ? "lg" : "2xs"}
          variant="plain"
          ml="auto"
          aria-label="Edit labels"
          data-testid="task-label-edit-button"
          onClick={() => props.onEdit()}
        >
          <PencilIcon size={14} />
        </IconButton>
      </div>

      <A
        href="/views/note-tasks"
        class={noteTasksLinkClass}
        data-touch={touch()}
      >
        Open tasks in notes →
      </A>

      <div class={itemsClass}>
        {item(null, "All tasks", props.total)}
        <For each={props.labels}>
          {(label) =>
            item(
              label.name,
              `#${label.name}`,
              props.counts.get(label.name),
              label.meaning,
            )
          }
        </For>
      </div>
    </div>
  );
};

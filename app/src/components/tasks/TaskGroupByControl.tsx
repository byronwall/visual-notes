import { For } from "solid-js";
import { css } from "styled-system/css";
import { TASK_GROUP_BYS, type TaskGroupBy } from "./taskGroups";

type Props = {
  value: TaskGroupBy;
  onChange: (by: TaskGroupBy) => void;
  /** Tall buttons for the phone popover. */
  touch?: boolean;
};

const NAMES: Record<TaskGroupBy, string> = {
  when: "When",
  label: "Label",
  source: "Source",
};

const rowClass = css({
  display: "flex",
  alignItems: "center",
  gap: "1",
  pl: "2.5",
  fontSize: "xs",
  color: "fg.subtle",
});

const optionClass = css({
  minH: "6",
  px: "1.5",
  borderRadius: "l2",
  fontSize: "xs",
  color: "fg.muted",
  cursor: "pointer",
  transitionProperty: "background-color",
  transitionDuration: "fast",
  _hover: { bg: "bg.hover", color: "fg.default" },
  "&[aria-pressed=true]": {
    bg: "bg.selected",
    color: "fg.selected",
    fontWeight: "medium",
  },
  "&[data-touch=true]": { minH: "11", px: "3", fontSize: "sm" },
  _focusVisible: {
    outline: "2px solid token(colors.border.focus)",
    outlineOffset: "-2px",
  },
});

/** How the page splits tasks into sections: Now/Later, label, or source. */
export const TaskGroupByControl = (props: Props) => (
  <div class={rowClass} role="group" aria-label="Group tasks by">
    <span>Group</span>
    <For each={TASK_GROUP_BYS}>
      {(by) => (
        <button
          type="button"
          class={optionClass}
          aria-pressed={props.value === by}
          data-touch={props.touch ? "true" : "false"}
          data-testid={`task-group-${by}`}
          onClick={() => props.onChange(by)}
        >
          {NAMES[by]}
        </button>
      )}
    </For>
  </div>
);

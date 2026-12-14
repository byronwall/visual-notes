import { XIcon } from "lucide-solid";
import { Show } from "solid-js";
import { css } from "styled-system/css";

type Props = {
  tag: string | null;
  /** Open tasks with the tag. */
  count: number;
  onClear: (tag: string) => void;
};

const chipClass = css({
  display: "inline-flex",
  alignItems: "center",
  gap: "1",
  minW: "0",
  minH: { base: "11", lg: "5" },
  px: "1.5",
  borderRadius: "l2",
  bg: "bg.selected",
  color: "fg.selected",
  fontSize: "sm",
  fontWeight: "medium",
  fontVariantNumeric: "tabular-nums",
  whiteSpace: "nowrap",
  cursor: "pointer",
  _hover: { bg: "bg.hover" },
  _focusVisible: {
    outline: "2px solid token(colors.border.focus)",
    outlineOffset: "-2px",
  },
});

const nameClass = css({ maxW: "12rem", truncate: true });

/** The active tag filter, next to the due counts. Click to clear it. */
export const TaskTagFilter = (props: Props) => (
  <Show when={props.tag}>
    {(tag) => (
      <button
        type="button"
        class={chipClass}
        aria-label={`Clear tag filter ${tag()}`}
        data-testid="task-filter-tag"
        onClick={() => props.onClear(tag())}
      >
        <span class={nameClass}>#{tag()}</span>
        <span>{props.count}</span>
        <XIcon size={14} />
      </button>
    )}
  </Show>
);

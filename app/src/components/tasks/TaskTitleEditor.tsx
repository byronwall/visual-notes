import { onMount } from "solid-js";
import { css, cx } from "styled-system/css";

type Props = {
  /** The preview's type styles, so editing does not move a single line. */
  class: string;
  value: string;
  disabled: boolean;
  testId: string;
  onInput: (value: string) => void;
  onBlur: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
};

// Sizes the cell: it wraps as the text does, so the row grows with it.
const mirrorClass = css({
  visibility: "hidden",
  whiteSpace: "pre-wrap",
});

const inputClass = css({
  position: "absolute",
  inset: "0",
  w: "full",
  h: "full",
  appearance: "none",
  display: "block",
  bg: "transparent",
  borderWidth: "0",
  m: "0",
  px: "0",
  outline: "none",
  resize: "none",
  overflow: "hidden",
  _placeholder: { color: "fg.subtle" },
});

/**
 * A title field that sits on top of the hidden preview, in the same grid cell.
 * The cell is as tall as the taller of the preview and the typed text.
 */
export const TaskTitleEditor = (props: Props) => {
  let ref: HTMLTextAreaElement | undefined;

  onMount(() =>
    queueMicrotask(() => {
      ref?.focus();
      ref?.setSelectionRange(0, ref.value.length);
    }),
  );

  return (
    <>
      <div class={cx(props.class, mirrorClass)} aria-hidden="true">
        {props.value}
        {"​"}
      </div>
      <textarea
        ref={ref}
        class={cx(props.class, inputClass)}
        rows={1}
        value={props.value}
        disabled={props.disabled}
        aria-label="Task title"
        placeholder="Task title  #tag  @fri  ~30m"
        data-testid={props.testId}
        onClick={(event) => event.stopPropagation()}
        // A title is one line of text that wraps, so a pasted break is a space.
        onInput={(event) =>
          props.onInput(event.currentTarget.value.replace(/[\r\n]+/g, " "))
        }
        onBlur={() => props.onBlur()}
        onKeyDown={(event) => {
          // Enter saves; it never adds a line.
          if (event.key === "Enter") event.preventDefault();
          props.onKeyDown(event);
        }}
      />
    </>
  );
};

import { onCleanup, onMount } from "solid-js";
import { css, cx } from "styled-system/css";

type Props = {
  /** The preview's type styles, so editing does not move a single line. */
  class: string;
  value: string;
  disabled: boolean;
  testId: string;
  onGrow: (px: number) => void;
  onInput: (value: string) => void;
  onBlur: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
};

const inputClass = css({
  position: "absolute",
  top: "0",
  insetX: "0",
  zIndex: 2,
  w: "full",
  appearance: "none",
  display: "block",
  bg: "transparent",
  borderWidth: "0",
  p: "0",
  outline: "none",
  resize: "none",
  overflow: "hidden",
  _placeholder: { color: "fg.subtle" },
});

/**
 * A title field on top of the hidden preview. It is out of the flow: the row
 * keeps the preview's size, and a longer text hangs over the rows below.
 */
export const TaskTitleEditor = (props: Props) => {
  let ref: HTMLTextAreaElement | undefined;

  const fit = () => {
    if (!ref) return;
    const preview = ref.previousElementSibling as HTMLElement;
    ref.style.height = "0px";
    const height = Math.max(ref.scrollHeight, preview.offsetHeight);
    ref.style.height = `${height}px`;
    props.onGrow(height - preview.offsetHeight);
  };

  onMount(() =>
    queueMicrotask(() => {
      fit();
      ref?.focus();
      ref?.setSelectionRange(0, ref.value.length);
    }),
  );
  onCleanup(() => props.onGrow(0));

  return (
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
      onInput={(event) => {
        props.onInput(event.currentTarget.value.replace(/[\r\n]+/g, " "));
        fit();
      }}
      onBlur={() => props.onBlur()}
      onKeyDown={(event) => {
        // Enter saves; it never adds a line.
        if (event.key === "Enter") event.preventDefault();
        props.onKeyDown(event);
      }}
    />
  );
};

import { InputRule } from "@tiptap/core";
import { css } from "styled-system/css";
import { CheckItem } from "~/lib/note-content/check-item";
import {
  createSolidNodeViewRenderer,
  NodeViewContent,
  NodeViewWrapper,
  useSolidNodeView,
} from "../nodeviews";
import { lineBlockShortcuts } from "./lineBlockShortcuts";

export const lineRowClass = css({
  display: "flex",
  alignItems: "flex-start",
  gap: "2",
  my: "1",
});
export const lineCheckboxClass = css({
  mt: "0.35em",
  w: "4",
  h: "4",
  flexShrink: "0",
  cursor: "pointer",
  accentColor: "var(--colors-blue-9)",
});
/** A task block's box is round, so it reads apart from a plain checkbox. */
export const taskCheckboxClass = css({
  appearance: "none",
  borderRadius: "full",
  borderWidth: "1.5px",
  borderColor: "fg.muted",
  bg: "bg.default",
  "&:checked": {
    bg: "var(--colors-blue-9)",
    borderColor: "var(--colors-blue-9)",
    boxShadow: "inset 0 0 0 2px white",
  },
});
export const lineTextClass = css({
  flex: "1",
  minW: "0",
  "&[data-done=true]": { color: "fg.muted", textDecorationLine: "line-through" },
});

function CheckItemNodeView() {
  const { state } = useSolidNodeView<{ id: string | null; checked: boolean }>();
  const checked = () => Boolean(state().node.attrs.checked);

  // Update this node by position: the renderer's updateAttributes targets
  // the node at the selection, which is a different line when clicking.
  const toggle = () => {
    const { editor, getPos } = state();
    const pos = getPos();
    if (typeof pos !== "number" || editor.isDestroyed) return;
    const node = editor.state.doc.nodeAt(pos);
    if (!node) return;
    editor.view.dispatch(
      editor.state.tr.setNodeMarkup(pos, undefined, {
        ...node.attrs,
        checked: !node.attrs.checked,
      }),
    );
  };

  return (
    <NodeViewWrapper
      class={lineRowClass}
      data-id={state().node.attrs.id ?? undefined}
      data-check-item=""
    >
      <input
        type="checkbox"
        contentEditable={false}
        class={lineCheckboxClass}
        checked={checked()}
        aria-label={checked() ? "Uncheck" : "Check"}
        data-check-action="true"
        onMouseDown={(e) => e.preventDefault()}
        onChange={toggle}
      />
      <NodeViewContent as="div" class={lineTextClass} data-done={checked()} />
    </NodeViewWrapper>
  );
}

/**
 * Editor version of the plain checkbox line: `[ ] ` / `[x] ` at the start of
 * a line makes one. It is not a task; `/task` makes a task block.
 */
export const CheckItemEditor = CheckItem.extend({
  addNodeView() {
    return createSolidNodeViewRenderer(CheckItemNodeView, {
      stopEvent: ({ event }) =>
        !!(event.target as HTMLElement | null)?.closest(
          "[data-check-action='true']",
        ),
    });
  },

  addInputRules() {
    return [
      new InputRule({
        find: /^\s*\[( |x|X)?\]\s$/,
        handler: ({ state, range, match }) => {
          // Top level only: agent markdown reads `- [ ]` only there.
          const $from = state.doc.resolve(range.from);
          if ($from.parent.type.name !== "paragraph" || $from.depth !== 1)
            return null;
          state.tr
            .delete(range.from, range.to)
            .setBlockType(range.from, range.from, this.type, {
              checked: (match[1] ?? "").toLowerCase() === "x",
            });
        },
      }),
    ];
  },

  addKeyboardShortcuts() {
    return lineBlockShortcuts(this.editor, this.name, { checked: false });
  },
});

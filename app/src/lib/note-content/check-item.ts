import { Node, mergeAttributes } from "@tiptap/core";

/**
 * A plain checkbox line: a checked flag and inline text, nothing else. It is
 * not a task; a real task is a `taskRef` (task-ref.ts). Markdown writes it as
 * a top-level `- [ ] text` / `- [x] text` line. The editor layers a Solid
 * NodeView on top (components/editor/extensions/CheckItemView.tsx).
 */
export const CheckItem = Node.create({
  name: "checkItem",
  group: "block",
  content: "inline*",
  defining: true,

  addAttributes() {
    return {
      checked: {
        default: false,
        keepOnSplit: false,
        parseHTML: (el: HTMLElement) =>
          el.getAttribute("data-checked") === "true",
        renderHTML: (attrs: { checked?: boolean }) => ({
          "data-checked": attrs.checked ? "true" : "false",
        }),
      },
    };
  },

  parseHTML() {
    return [
      { tag: "div[data-check-item]", contentElement: "span[data-check-text]" },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-check-item": "",
        class: "check-item",
      }),
      [
        "input",
        {
          type: "checkbox",
          disabled: "disabled",
          ...(node.attrs.checked ? { checked: "checked" } : {}),
        },
      ],
      ["span", { "data-check-text": "" }, 0],
    ];
  },
});

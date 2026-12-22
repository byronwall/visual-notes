import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { expect, it } from "vitest";
import { CheckItem } from "~/lib/note-content/check-item";
import { TaskRef } from "~/lib/note-content/task-ref";
import { lineBlockShortcuts } from "./lineBlockShortcuts";

const FRESH = {
  checkItem: { checked: false },
  taskRef: { taskId: null, status: "waiting" },
};

/** Press Enter with `from..to` selected inside a line that says "Buy milk". */
function enter(
  type: keyof typeof FRESH,
  attrs: Record<string, unknown>,
  from: number,
  to = from,
) {
  const text = [{ type: "text", text: "Buy milk" }];
  const editor = new Editor({
    element: null,
    extensions: [StarterKit, CheckItem, TaskRef],
    content: { type: "doc", content: [{ type, attrs, content: text }] },
  });
  Object.defineProperty(editor, "isDestroyed", { get: () => false });
  editor.commands.setTextSelection({ from: from + 1, to: to + 1 });
  lineBlockShortcuts(editor, type, FRESH[type]).Enter();
  const lines: string[] = [];
  editor.state.doc.forEach((node) => {
    if (node.type.name !== type) return;
    const mark = node.attrs.taskId ?? (node.attrs.checked ? "[x]" : "[ ]");
    lines.push(`${mark} ${node.textContent}`);
  });
  return lines;
}

it("splits a plain checkbox line at the caret or over a selection", () => {
  const plain = { checked: false };
  expect(enter("checkItem", plain, 8)).toEqual(["[ ] Buy milk", "[ ] "]);
  expect(enter("checkItem", plain, 3)).toEqual(["[ ] Buy", "[ ]  milk"]);
  expect(enter("checkItem", plain, 0, 8)).toEqual(["[ ] ", "[ ] "]);
  expect(enter("checkItem", { checked: true }, 3)).toEqual([
    "[x] Buy",
    "[ ]  milk",
  ]);
});

it("keeps a task with the first part of its text", () => {
  const task = { taskId: "t1", status: "completed" };
  expect(enter("taskRef", task, 3)).toEqual(["t1 Buy", "[ ]  milk"]);
  // At the start, the text stays with its task and a new line opens above.
  expect(enter("taskRef", task, 0)).toEqual(["[ ] ", "t1 Buy milk"]);
});

import type { Editor } from "@tiptap/core";

/**
 * Enter continues with a fresh line of the same kind (an empty one ends the
 * run); Backspace at the start turns the line back into a paragraph. Shared
 * by checkbox lines and task blocks.
 */
export function lineBlockShortcuts(
  editor: Editor,
  name: string,
  fresh: Record<string, unknown>,
) {
  return {
    Enter: () => {
      const { $from, empty } = editor.state.selection;
      if ($from.parent.type.name !== name) return false;
      if (empty && $from.parent.content.size === 0)
        return editor.commands.setParagraph();
      return editor.commands.command(({ tr, state, dispatch }) => {
        if (!dispatch) return true;
        tr.deleteSelection();
        const at = tr.selection.$from;
        const type = state.schema.nodes[name];
        // At the start, the line keeps its own state and a new one opens above.
        if (at.parentOffset === 0 && at.parent.content.size > 0)
          tr.insert(at.before(), type.create(fresh));
        else tr.split(at.pos, 1, [{ type, attrs: fresh }]);
        tr.scrollIntoView();
        return true;
      });
    },
    Backspace: () => {
      const { $from, empty } = editor.state.selection;
      if (!empty || $from.parent.type.name !== name) return false;
      if ($from.parentOffset !== 0) return false;
      return editor.commands.setParagraph();
    },
  };
}

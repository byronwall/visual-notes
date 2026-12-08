import { fromNoteMarkdown } from "~/lib/note-content/note-markdown";
import type { NoteDoc } from "~/lib/note-content/types";

/** Reads the notes_get markdown dialect: task lines, [[links]], #tags, embeds. */
export function contentFromMarkdown(markdown: string): NoteDoc {
  return fromNoteMarkdown(markdown);
}

export function appendBlocks(current: NoteDoc, addition: string): NoteDoc {
  const added = fromNoteMarkdown(addition);
  return {
    ...current,
    content: [...(current.content ?? []), ...(added.content ?? [])],
  };
}

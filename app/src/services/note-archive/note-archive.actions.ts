import { action } from "@solidjs/router";
import { z } from "zod";
import { restoreNote } from "~/server/notes/note-archive";

export const restoreNoteAction = action(async (docId: string) => {
  "use server";
  const restored = await restoreNote(z.string().min(1).parse(docId));
  if (!restored) throw new Error("Not archived");
  return { ok: true, id: docId };
}, "note-archive-restore");

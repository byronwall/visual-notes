import { action } from "@solidjs/router";
import type { z } from "zod";
import { logActionEvent } from "~/server/events/action-events";
import * as labels from "~/server/tasks/label-store";
import * as store from "~/server/tasks/task-store";

// Router actions for the Tasks page. The logic lives in
// server/tasks/task-store.ts so the MCP connector writes the same way.

export const createTask = action(
  async (payload: z.infer<typeof store.createTaskInput>) => {
    "use server";
    return store.createTask(payload);
  },
  "task-create",
);

export const updateTask = action(
  async (payload: z.infer<typeof store.updateTaskInput>) => {
    "use server";
    const result = await store.updateTask(payload);
    // The Tasks page's own status changes show in Activity like an agent's.
    if (payload.status) {
      const [row] = await store.getTasks([payload.id]);
      await logActionEvent({
        eventType: "task.updated",
        entityType: "task",
        entityId: payload.id,
        payload: {
          title: row?.title ?? "",
          fieldsChanged: Object.keys(payload).filter((k) => k !== "id"),
          status: payload.status,
          ...(payload.closingNote ? { closingNote: payload.closingNote } : {}),
        },
      });
    }
    return result;
  },
  "task-update",
);

export const deleteTask = action(
  async (payload: z.infer<typeof store.deleteTaskInput>) => {
    "use server";
    return store.deleteTask(payload);
  },
  "task-delete",
);

export const moveTask = action(
  async (payload: z.infer<typeof store.moveTaskInput>) => {
    "use server";
    return store.moveTask(payload);
  },
  "task-move",
);

export const createTaskLabel = action(
  async (payload: z.input<typeof labels.createLabelInput>) => {
    "use server";
    return labels.createLabel(payload);
  },
  "task-label-create",
);

/** Renames a label, or merges it into the label that has the new name. */
export const updateTaskLabel = action(
  async (payload: z.input<typeof labels.updateLabelInput>) => {
    "use server";
    return labels.updateLabel(payload);
  },
  "task-label-update",
);

export const deleteTaskLabel = action(
  async (payload: z.input<typeof labels.deleteLabelInput>) => {
    "use server";
    return labels.deleteLabel(payload);
  },
  "task-label-delete",
);

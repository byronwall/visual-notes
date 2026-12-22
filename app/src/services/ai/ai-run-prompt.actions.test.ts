import { beforeEach, expect, it, vi } from "vitest";

const { db } = vi.hoisted(() => ({
  db: {
    promptVersion: { findUnique: vi.fn() },
    chatThread: { create: vi.fn(), update: vi.fn() },
    chatMessage: { create: vi.fn() },
    promptRun: { create: vi.fn() },
    $transaction: vi.fn((writes: unknown[]) => Promise.all(writes)),
  },
}));
vi.mock("~/server/db", () => ({ prisma: db }));
vi.mock("@solidjs/router", () => ({ action: (fn: unknown) => fn }));
vi.mock("~/services/ai/ai-auth", () => ({
  getMagicUserIdFromEvent: () => "user-1",
}));
vi.mock("~/server/events/action-events", () => ({ logActionEvent: vi.fn() }));
vi.mock("~/server/lib/ai", () => ({
  callLLM: async () => ({ output: "The answer", raw: {} }),
}));

import { logActionEvent } from "~/server/events/action-events";
import { runPrompt } from "./ai-run-prompt.actions";

beforeEach(() => {
  db.promptVersion.findUnique.mockResolvedValue({
    id: "version-1",
    template: "Summarize",
    Prompt: { id: "prompt-1", task: "Summary", defaultModel: "model" },
  });
  db.chatThread.create.mockResolvedValue({ id: "thread-1" });
});

it("posts no error after the answer when the run record cannot be saved", async () => {
  // As when the prompt is deleted while the model answers.
  db.promptRun.create.mockRejectedValue(new Error("foreign key"));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});

  await runPrompt({ promptVersionId: "version-1", noteId: "note-1" });
  await vi.waitFor(() => expect(db.promptRun.create).toHaveBeenCalled());
  await new Promise((done) => setTimeout(done, 0));

  const answers = db.chatMessage.create.mock.calls
    .map(([{ data }]) => data)
    .filter((data) => data.role === "assistant")
    .map((data) => data.contentHtml);
  expect(answers).toHaveLength(1);
  expect(answers[0]).toContain("The answer");
  expect(log).toHaveBeenCalled();
});

it("links the finished event of a background run to its run record", async () => {
  db.promptRun.create.mockResolvedValue({ id: "run-1" });

  await runPrompt({ promptVersionId: "version-1", noteId: "note-1" });

  await vi.waitFor(() =>
    expect(logActionEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "ai.prompt.run_finished",
        entityId: "run-1",
      }),
    ),
  );
});

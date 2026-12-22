import { action } from "@solidjs/router";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "~/server/db";
import { callLLM } from "~/server/lib/ai";
import {
  looksLikeMarkdown,
  normalizeMarkdownToHtml,
  sanitizeHtmlContent,
} from "~/server/lib/markdown";
import { getMagicUserIdFromEvent } from "~/services/ai/ai-auth";
import { logActionEvent } from "~/server/events/action-events";

const runInput = z
  .object({
    promptId: z.string().optional(),
    promptVersionId: z.string().optional(),
    noteId: z.string().optional(),
    model: z.string().optional(),
    vars: z.record(z.any()).optional(),
    selection_text: z.string().optional(),
    selection_html: z.string().optional(),
    doc_text: z.string().optional(),
    doc_html: z.string().optional(),
  })
  .refine((v) => Boolean(v.promptId || v.promptVersionId), {
    message: "promptId or promptVersionId is required",
    path: ["promptId"],
  });

type RunPromptResponse =
  | { threadId: string }
  | {
      runId: string;
      outputHtml: string | null;
      outputText: string | null;
      compiledPrompt: string;
      systemPrompt: string | null;
      threadId: null;
    };

export const runPrompt = action(
  async (payload: z.infer<typeof runInput>): Promise<RunPromptResponse> => {
    "use server";
    const input = runInput.parse(payload);
    const userId = getMagicUserIdFromEvent();
    await logActionEvent({
      eventType: "ai.prompt.run_started",
      entityType: "prompt_run",
      entityId: input.promptVersionId ?? input.promptId ?? null,
      relatedDocId: input.noteId ?? null,
      payload: {
        promptId: input.promptId ?? null,
        promptVersionId: input.promptVersionId ?? null,
        hasSelection: Boolean(input.selection_text?.trim()),
      },
      context: { actorId: userId, actorType: "magic_user" },
    });

    const version = await loadVersion(input);
    const vars = promptVars(input);
    const compiledUser = await renderMustache(
      withSelection(version.template, vars),
      vars,
    );
    const call = {
      system: version.system ?? undefined,
      user: compiledUser,
      model:
        input.model ?? version.modelOverride ?? version.Prompt.defaultModel,
      temperature: version.tempOverride ?? version.Prompt.defaultTemp ?? 0.2,
      top_p: version.topPOverride ?? version.Prompt.defaultTopP ?? undefined,
      noteId: input.noteId,
    };
    const run: RunRecord = {
      promptVersionId: version.id,
      model: call.model,
      inputVars: vars as Prisma.InputJsonValue,
      compiledPrompt: compiledUser,
      systemUsed: call.system ?? null,
      noteId: input.noteId ?? null,
    };
    const logFinished: LogFinished = (entityId, status, details) =>
      logActionEvent({
        eventType: "ai.prompt.run_finished",
        entityType: "prompt_run",
        entityId,
        relatedDocId: input.noteId ?? null,
        payload: { status, model: call.model, ...details },
        context: { actorId: userId, actorType: "magic_user" },
      });

    if (input.noteId) {
      const title = threadTitle(
        version.Prompt.task,
        String(vars.selection_text),
      );
      const threadId = await openThread(
        userId,
        input.noteId,
        title,
        compiledUser,
      );
      void answerInThread(threadId, call, run, logFinished);
      return { threadId };
    }

    const { output, raw } = await callLLM(call);
    const outputHtml = output?.trim() ? toHtml(output) : null;
    const created = await prisma.promptRun.create({
      data: {
        ...run,
        outputHtml,
        rawResponse: raw as Prisma.InputJsonValue,
        ...runStatus(output),
      },
      select: { id: true },
    });
    await logFinished(created.id, runStatus(output).status, {
      outputLength: output?.length ?? 0,
    });
    return {
      runId: created.id,
      outputHtml,
      outputText: output ?? null,
      compiledPrompt: compiledUser,
      systemPrompt: call.system || null,
      threadId: null,
    };
  },
  "ai-run-prompt",
);

type RunInput = z.infer<typeof runInput>;

type RunRecord = Omit<
  Prisma.PromptRunUncheckedCreateInput,
  "outputHtml" | "rawResponse" | "status" | "error"
>;

type LogFinished = (
  entityId: string,
  status: "SUCCESS" | "ERROR",
  details: Record<string, unknown>,
) => Promise<void>;

/** The requested version, or the prompt's active version, with its prompt. */
async function loadVersion(input: RunInput) {
  const prompt = {
    id: true,
    task: true,
    defaultModel: true,
    defaultTemp: true,
    defaultTopP: true,
  } as const;
  if (input.promptVersionId) {
    const version = await prisma.promptVersion.findUnique({
      where: { id: input.promptVersionId },
      include: { Prompt: { select: prompt } },
    });
    if (!version?.Prompt) throw new Error("Prompt version not found");
    return { ...version, Prompt: version.Prompt };
  }
  if (!input.promptId) throw new Error("Prompt version not found");
  const found = await prisma.prompt.findUnique({
    where: { id: input.promptId },
    select: { ...prompt, activeVersion: true },
  });
  if (!found?.activeVersion) throw new Error("No active version");
  const { activeVersion, ...rest } = found;
  return { ...activeVersion, Prompt: rest };
}

/**
 * Template variables: the caller's `vars`, then the selection and document
 * fields. A non-blank `vars.selection_text` wins over `selection_text`, and
 * `selection` defaults to the selection text.
 */
function promptVars(input: RunInput): Record<string, unknown> {
  const base: Record<string, unknown> = input.vars ?? {};
  const selection_text =
    nonBlank(base.selection_text) ?? input.selection_text ?? "";
  const vars: Record<string, unknown> = {
    ...base,
    selection_text,
    selection_html: input.selection_html ?? "",
    doc_text: input.doc_text ?? "",
    doc_html: input.doc_html ?? "",
  };
  if (!nonBlank(vars.selection)) vars.selection = selection_text;
  return vars;
}

/** Appends `{{selection}}` when there is a selection the template never uses. */
function withSelection(template: string, vars: Record<string, unknown>) {
  if (!nonBlank(vars.selection) || template.includes("{{selection")) {
    return template;
  }
  console.log("[ai.runPrompt] normalized template with selection placeholder");
  return `${template}\n\n{{selection}}`;
}

function nonBlank(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function threadTitle(task: string, selection: string) {
  if (task) return `Prompt: ${task}`;
  const sel = selection.trim();
  if (!sel) return "Prompt run";
  return `Selection: ${sel.slice(0, 40)}${sel.length > 40 ? "…" : ""}`;
}

function toHtml(text: string) {
  return sanitizeHtmlContent(
    looksLikeMarkdown(text) ? normalizeMarkdownToHtml(text) : text,
  );
}

function runStatus(output: string | undefined) {
  return output
    ? { status: "SUCCESS" as const, error: null }
    : { status: "ERROR" as const, error: "empty output" };
}

/** Creates a LOADING chat thread on the note with the compiled prompt as its first message. */
async function openThread(
  userId: string,
  noteId: string,
  title: string,
  compiledUser: string,
) {
  const { id } = await prisma.chatThread.create({
    data: {
      userId,
      noteId,
      title,
      status: "LOADING",
      hasUnread: false,
      lastMessageAt: new Date(),
    },
    select: { id: true },
  });
  await prisma.chatMessage.create({
    data: { threadId: id, role: "user", contentHtml: toHtml(compiledUser) },
  });
  return id;
}

/**
 * Runs the prompt in the background and posts the answer to the thread. On
 * any error before the answer is posted, it posts an error message and records
 * an ERROR run instead.
 */
async function answerInThread(
  threadId: string,
  call: Parameters<typeof callLLM>[0],
  run: RunRecord,
  logFinished: LogFinished,
) {
  let answered = false;
  try {
    const { output, raw } = await callLLM(call);
    const outputHtml = output?.trim() ? toHtml(output) : "<p>(no response)</p>";
    await postAnswer(threadId, outputHtml);
    answered = true;
    const created = await prisma.promptRun.create({
      data: {
        ...run,
        outputHtml,
        rawResponse: raw as Prisma.InputJsonValue,
        ...runStatus(output),
      },
      select: { id: true },
    });
    await logFinished(created.id, runStatus(output).status, {
      outputLength: output?.length ?? 0,
    });
    console.log(
      `[ai.runPrompt/bg] version=${run.promptVersionId} model=${run.model} ok=${!!output}`,
    );
  } catch (e) {
    console.error(`[ai.runPrompt/bg] error thread=${threadId}`, e);
    // The thread has its answer; only the run record is missing.
    if (answered) return;
    const error = (e as Error)?.message || "background error";
    try {
      await postAnswer(
        threadId,
        "<p>There was an error generating a response. Please try again.</p>",
      );
      const failed = await prisma.promptRun.create({
        data: {
          ...run,
          outputHtml: null,
          rawResponse: Prisma.JsonNull,
          status: "ERROR",
          error,
        },
        select: { id: true },
      });
      await logFinished(failed.id, "ERROR", { error });
    } catch (failure) {
      console.error(
        `[ai.runPrompt/bg] error not recorded thread=${threadId}`,
        failure,
      );
    }
  }
}

/**
 * Adds the assistant message and marks the thread DONE and unread, together:
 * a failed status write must not leave an answer that an error message follows.
 */
async function postAnswer(threadId: string, contentHtml: string) {
  await prisma.$transaction([
    prisma.chatMessage.create({
      data: { threadId, role: "assistant", contentHtml },
    }),
    prisma.chatThread.update({
      where: { id: threadId },
      data: { status: "DONE", hasUnread: true, lastMessageAt: new Date() },
    }),
  ]);
}

async function renderMustache(
  template: string,
  vars: Record<string, unknown>,
): Promise<string> {
  const { default: Mustache } = await import("mustache");
  const rendered = await Mustache.render(template, vars);
  if (!rendered.trim()) return "";
  return rendered;
}

import type { Prisma } from "@prisma/client";
import { prisma } from "~/server/db";

/**
 * Logs a paid call made outside `callLLM` (decision models, embeddings,
 * transcription). `summary` stands in for the prompt, which can be huge. A
 * failed log line must not fail the call it describes.
 */
export async function recordPaidCall(call: {
  model: string;
  trigger: string;
  summary: string;
  tokens?: number | null;
  noteId?: string;
  error?: string;
}) {
  await prisma.llmRequest
    .create({
      data: {
        model: call.model,
        trigger: call.trigger,
        userPrompt: call.summary,
        status: call.error ? "ERROR" : "SUCCESS",
        error: call.error ?? null,
        promptTokens: call.tokens ?? null,
        totalTokens: call.tokens ?? null,
        noteId: call.noteId ?? null,
      },
    })
    .catch((error) => console.warn("[llm] paid call not recorded", error));
}

export async function callLLM(opts: {
  system?: string;
  user: string;
  model: string;
  temperature?: number;
  /** Responses API tools, e.g. [{ type: "web_search" }]. */
  tools?: unknown[];
  /** Reasoning effort for reasoning models. */
  effort?: "low" | "medium" | "high";
  top_p?: number;
  noteId?: string;
  /** What started the call (see `LlmRequest.trigger`). */
  trigger?: string;
  /** JSON schema for Structured Outputs; the output is then that JSON text. */
  schema?: { name: string; schema: Record<string, unknown> };
}) {
  // Reasoning models (GPT-5 and later, o-series) reject sampling parameters.
  const supportsSampling = !/^(gpt-([5-9]|\d{2,})|o\d)/.test(opts.model);
  const temperature = supportsSampling ? opts.temperature ?? 0.2 : undefined;
  const topP = supportsSampling ? opts.top_p : undefined;

  // Create a centralized LLM request log record first (status PARTIAL)
  const req = await prisma.llmRequest.create({
    data: {
      model: opts.model,
      system: opts.system ?? null,
      userPrompt: opts.user,
      temperature: temperature ?? null,
      topP: topP ?? null,
      status: "PARTIAL",
      noteId: opts.noteId ?? null,
      trigger: opts.trigger ?? null,
    },
  });

  const json = await postReply(req.id, {
    model: opts.model,
    // Provide plain string input for maximal compatibility with Responses API
    input: opts.system ? `${opts.system}\n\n${opts.user}` : opts.user,
    temperature,
    top_p: topP,
    ...(opts.tools ? { tools: opts.tools } : {}),
    ...(opts.effort ? { reasoning: { effort: opts.effort } } : {}),
    ...(opts.schema
      ? {
          text: {
            format: { type: "json_schema", strict: true, ...opts.schema },
          },
        }
      : {}),
  });
  const output = replyText(json);
  const usage = json?.usage;

  await prisma.llmRequest.update({
    where: { id: req.id },
    data: {
      status: output ? "SUCCESS" : "ERROR",
      outputText: output ?? null,
      rawResponse: json as Prisma.InputJsonValue,
      usage: (usage ?? null) as Prisma.InputJsonValue,
      ...usageTokens(usage),
      error: output ? null : "empty output",
    },
  });

  if (!output) {
    console.error(
      "[llm] empty output. raw=",
      JSON.stringify(json).slice(0, 800),
    );
  }
  return { output, raw: json };
}

/** A Responses API or Chat Completions reply; every field is unchecked. */
type LlmReply = {
  output_text?: unknown;
  output?: unknown;
  choices?: { message?: { content?: unknown } }[];
  usage?: Record<string, unknown>;
} | null;

/**
 * Posts to the Responses API. On an HTTP, network or parse error it marks the
 * request row ERROR and rethrows. Only an HTTP error stores its parsed body;
 * if that write fails, it retries with status and error only.
 */
async function postReply(
  id: string,
  body: Record<string, unknown>,
): Promise<LlmReply> {
  let raw: { rawResponse: Prisma.InputJsonValue } | undefined;
  try {
    const res = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.OPENAI_API_KEY!}`,
      },
      body: JSON.stringify(body),
    });
    const txt = await res.text();
    if (res.ok) return JSON.parse(txt);
    raw = { rawResponse: safeParseJson(txt) as Prisma.InputJsonValue };
    console.error("[llm] error:", txt.slice(0, 500));
    throw new Error(`OpenAI ${res.status}: ${txt.slice(0, 400)}`);
  } catch (err) {
    try {
      await markError(id, err, raw);
    } catch (dbErr) {
      if (!raw) throw dbErr;
      await markError(id, dbErr);
      throw dbErr;
    }
    throw err;
  }
}

function markError(
  id: string,
  err: unknown,
  raw?: { rawResponse: Prisma.InputJsonValue },
) {
  const message = (err as { message?: unknown } | null)?.message;
  return prisma.llmRequest.update({
    where: { id },
    data: {
      status: "ERROR",
      error: String(message || err || "unknown error"),
      ...raw,
    },
  });
}

/**
 * The reply text: `output_text`, else the joined text parts of the Responses
 * `output` items, else the Chat Completions message content.
 */
function replyText(json: LlmReply): string | undefined {
  const text: string | undefined = (
    json?.output_text as { trim?: () => string } | undefined
  )?.trim?.();
  if (text) return text;

  const parts = Array.isArray(json?.output)
    ? json.output
        .flatMap((item) => (Array.isArray(item?.content) ? item.content : []))
        .map((part) => part?.text ?? part?.output_text)
        .filter(isText)
        .map((part) => part.trim())
    : [];
  if (parts.length) return parts.join("\n").trim();

  return chatText(json?.choices?.[0]?.message?.content) ?? text;
}

function chatText(content: unknown): string | undefined {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return undefined;
  const parts = content.map((part) => part?.text).filter(isText);
  return parts.length ? parts.join("\n").trim() : undefined;
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Token counts from Responses (`input_tokens`) or Chat (`prompt_tokens`) usage. */
function usageTokens(usage: Record<string, unknown> | undefined) {
  const count = (value: unknown) => (typeof value === "number" ? value : null);
  return {
    promptTokens: count(usage?.prompt_tokens ?? usage?.input_tokens),
    completionTokens: count(usage?.completion_tokens ?? usage?.output_tokens),
    totalTokens: count(usage?.total_tokens),
  };
}

function safeParseJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

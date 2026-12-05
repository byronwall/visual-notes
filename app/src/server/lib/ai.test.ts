import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("~/server/db", () => ({
  prisma: {
    llmRequest: {
      create: vi.fn(async () => ({ id: "request" })),
      update: vi.fn(async () => ({})),
    },
  },
}));

import { prisma } from "~/server/db";
import { callLLM } from "./ai";

const reply = {
  output: [{ content: [{ type: "output_text", text: "Draft" }] }],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Responses sampling parameters", () => {
  it.each(["gpt-5", "gpt-5-mini", "gpt-6.1-terra", "gpt-6-luna", "o3"])(
    "omits unsupported sampling settings for %s",
    async (model) => {
      const fetchMock = vi.fn<typeof fetch>(
        async () => new Response(JSON.stringify(reply)),
      );
      vi.stubGlobal("fetch", fetchMock);
      const result = await callLLM({
        model,
        user: "Summarize",
        temperature: 0.2,
        top_p: 0.9,
      });
      const body = JSON.parse(fetchMock.mock.calls[0][1]!.body as string);
      expect(body).not.toHaveProperty("temperature");
      expect(body).not.toHaveProperty("top_p");
      expect(result.output).toBe("Draft");
    },
  );

  it("preserves sampling for models that support it", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify(reply)),
    );
    vi.stubGlobal("fetch", fetchMock);
    await callLLM({ model: "gpt-4o-mini", user: "Summarize", top_p: 0.9 });
    const body = JSON.parse(fetchMock.mock.calls[0][1]!.body as string);
    expect(body.temperature).toBe(0.2);
    expect(body.top_p).toBe(0.9);
  });
});

describe("reply parsing", () => {
  async function run(reply: unknown) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(reply))),
    );
    const { output } = await callLLM({ model: "gpt-5", user: "Hi" });
    return {
      output,
      row: vi.mocked(prisma.llmRequest.update).mock.calls[0][0].data,
    };
  }

  it("joins the text parts of Responses message items and reads usage", async () => {
    const { output, row } = await run({
      output: [
        { type: "reasoning", summary: [] },
        { type: "web_search_call", status: "completed" },
        {
          type: "message",
          content: [
            { type: "output_text", text: " First " },
            { type: "output_text", text: "  " },
            { type: "output_text", text: "Second" },
          ],
        },
      ],
      usage: { input_tokens: 12, output_tokens: 5, total_tokens: 17 },
    });
    expect(output).toBe("First\nSecond");
    expect(row).toMatchObject({
      status: "SUCCESS",
      promptTokens: 12,
      completionTokens: 5,
      totalTokens: 17,
    });
  });

  it("falls back to Chat Completions content", async () => {
    const { output, row } = await run({
      choices: [{ message: { content: " Hello " } }],
      usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
    });
    expect(output).toBe("Hello");
    expect(row).toMatchObject({ promptTokens: 3, completionTokens: 1 });
  });

  it("marks a reply with no text as an empty-output ERROR", async () => {
    const { output, row } = await run({ output: [{ type: "reasoning" }] });
    expect(output).toBeUndefined();
    expect(row).toMatchObject({
      status: "ERROR",
      error: "empty output",
      outputText: null,
      promptTokens: null,
    });
  });
});

describe("failed calls", () => {
  it("records one ERROR row with the OpenAI body and throws", async () => {
    const body = { error: { message: "Rate limit" } };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(body), { status: 429 })),
    );
    await expect(callLLM({ model: "gpt-5", user: "Hi" })).rejects.toThrow(
      "OpenAI 429",
    );
    const update = vi.mocked(prisma.llmRequest.update);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0].data).toMatchObject({
      status: "ERROR",
      error: `OpenAI 429: ${JSON.stringify(body)}`,
      rawResponse: body,
    });
  });

  it("falls back to status and error when the ERROR row write fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("busy", { status: 503 })),
    );
    const update = vi.mocked(prisma.llmRequest.update);
    update.mockRejectedValueOnce(new Error("db down"));
    await expect(callLLM({ model: "gpt-5", user: "Hi" })).rejects.toThrow(
      "db down",
    );
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1][0].data).toEqual({
      status: "ERROR",
      error: "db down",
    });
  });

  it.each([
    ["a fetch rejection", async () => Promise.reject(new Error("offline"))],
    ["an unparsable 2xx body", async () => new Response("not json")],
  ])("leaves rawResponse unset after %s", async (_, fetchImpl) => {
    vi.stubGlobal("fetch", vi.fn(fetchImpl));
    await expect(callLLM({ model: "gpt-5", user: "Hi" })).rejects.toThrow();
    const update = vi.mocked(prisma.llmRequest.update);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0].data).toMatchObject({ status: "ERROR" });
    expect(update.mock.calls[0][0].data).not.toHaveProperty("rawResponse");
  });
});

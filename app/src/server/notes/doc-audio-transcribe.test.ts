import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "~/server/db";
import { callLLM, recordPaidCall } from "~/server/lib/ai";
import { encodeForTranscription } from "./doc-audio-encode";
import { audioFileSize } from "./doc-audio-storage";
import { queueTranscription } from "./doc-audio-transcribe";

vi.mock("~/server/db", () => ({
  prisma: {
    docAudio: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
      findMany: vi.fn(),
    },
    doc: { findUnique: vi.fn(), update: vi.fn() },
  },
}));
vi.mock("~/server/lib/ai", () => ({
  callLLM: vi.fn(),
  recordPaidCall: vi.fn(),
}));
vi.mock("./embedding-refresh", () => ({ scheduleEmbeddingRefresh: vi.fn() }));
vi.mock("./doc-audio-encode", () => ({ encodeForTranscription: vi.fn() }));
vi.mock("./doc-audio-storage", () => ({
  audioFileSize: vi.fn(),
  resolveDocAudioStorageDir: () => "/tmp",
}));

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("queueTranscription", () => {
  it("keeps the queue running when a recording is deleted mid-job", async () => {
    vi.stubEnv("GROQ_API_KEY", "test");
    vi.mocked(prisma.docAudio.findUnique).mockResolvedValue({
      id: "a",
      docId: "d",
      fileName: "a.m4a",
    } as never);
    // The file and the row are both gone once the job reaches them.
    vi.mocked(prisma.docAudio.updateMany).mockResolvedValue({ count: 0 });
    vi.mocked(audioFileSize).mockRejectedValue(new Error("ENOENT"));

    queueTranscription("deleted");
    queueTranscription("next");

    await vi.waitFor(() =>
      expect(prisma.docAudio.findUnique).toHaveBeenCalledWith({
        where: { id: "next" },
      }),
    );
  });

  it("logs the pieces a failed job paid for and does not send them again", async () => {
    vi.stubEnv("GROQ_API_KEY", "test");
    vi.mocked(prisma.docAudio.findUnique).mockResolvedValue({
      id: "long",
      docId: "d",
      fileName: "long.m4a",
    } as never);
    vi.mocked(prisma.docAudio.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked(audioFileSize).mockResolvedValue(1024);
    const file = fileURLToPath(import.meta.url);
    vi.mocked(encodeForTranscription).mockResolvedValue({
      segments: [0, 3600, 7200].map((offset) => ({ file, offset })),
      cleanup: vi.fn(async () => {}),
    });
    const ok = () =>
      Response.json({ segments: [{ start: 0, end: 1, text: "hi" }] });
    const send = vi
      .fn()
      .mockImplementationOnce(async () => ok())
      .mockImplementationOnce(async () => new Response("", { status: 429 }))
      .mockImplementation(async () => ok());
    vi.stubGlobal("fetch", send);
    const failures = () =>
      vi
        .mocked(prisma.docAudio.updateMany)
        .mock.calls.filter(([c]) => c.data.transcriptStatus === "failed")
        .length;
    const summaries = () =>
      vi.mocked(recordPaidCall).mock.calls.map(([call]) => call.summary);

    queueTranscription("long");
    await vi.waitFor(() => expect(failures()).toBe(1));
    expect(summaries()).toEqual(["long.m4a (1 KB, 1 of 3 pieces)"]);

    // Let the failed job leave the queue; repeats while queued are ignored.
    await new Promise((resolve) => setTimeout(resolve));
    queueTranscription("long");
    // The mocked analysis returns nothing, so this try fails after the audio.
    await vi.waitFor(() => expect(failures()).toBe(2));
    expect(summaries()[1]).toBe("long.m4a (1 KB, 2 of 3 pieces)");
    expect(send).toHaveBeenCalledTimes(4);
  });

  it("keeps a paid transcript when a later step fails", async () => {
    vi.stubEnv("GROQ_API_KEY", "test");
    vi.mocked(prisma.docAudio.findUnique).mockResolvedValue({
      id: "late",
      docId: "d",
      fileName: "late.m4a",
    } as never);
    vi.mocked(prisma.docAudio.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked(audioFileSize).mockResolvedValue(1024);
    vi.mocked(encodeForTranscription).mockResolvedValue({
      segments: [{ file: fileURLToPath(import.meta.url), offset: 0 }],
      cleanup: vi.fn().mockRejectedValue(new Error("temp dir is busy")),
    });
    vi.stubGlobal("fetch", async () =>
      Response.json({ segments: [{ start: 0, end: 1, text: "hi" }] }),
    );
    vi.mocked(callLLM).mockResolvedValue({
      output: JSON.stringify({ title: "T", sections: [], tasks: [] }),
    } as never);
    vi.mocked(prisma.docAudio.update).mockResolvedValue({
      docId: "d",
    } as never);
    vi.mocked(prisma.docAudio.findMany).mockResolvedValue([]);
    vi.mocked(prisma.doc.findUnique).mockResolvedValue({ title: "" } as never);
    vi.mocked(prisma.doc.update).mockRejectedValue(new Error("db is down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    queueTranscription("late");
    await vi.waitFor(() => expect(prisma.doc.update).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve));

    expect(recordPaidCall).toHaveBeenCalledTimes(1);
    expect(prisma.docAudio.update).toHaveBeenCalledTimes(1);
    // Only the "pending" write at the start; nothing marks the row failed.
    expect(prisma.docAudio.updateMany).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

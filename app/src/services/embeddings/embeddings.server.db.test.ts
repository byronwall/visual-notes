import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  testDatabaseEnabled as enabled,
  testDatabaseUrl as url,
} from "~/test/database";

// Missing mode takes the oldest notes without a vector. A note that gives no
// text to embed must not hold a batch slot forever, or newer notes never get
// a vector. A note whose text is cleared must lose its old vectors.

const { client: db } = vi.hoisted(() => ({
  client: { current: null as PrismaClient | null },
}));
vi.mock("~/server/db", () => ({
  get prisma() {
    return db.current;
  },
}));
vi.mock("@solidjs/router", () => ({ query: (fn: unknown) => fn }));
vi.mock("~/env/server", () => ({
  serverEnv: { OPENAI_API_KEY: "mock-key", EMBEDDING_MODEL: "mock-model" },
}));
vi.mock("~/services/embeddings/embeddings.utils", () => ({
  embedBatched: vi.fn(async (texts: string[]) => texts.map(() => [1, 0, 0])),
}));

const { embedBatched } = await import("./embeddings.utils");
const { processEmbeddingRun } = await import("./embeddings.server");
const { fetchEmbeddingRun } = await import("./embeddings.queries");
const { chunkDocs } = await import("./embeddings.chunks");
const { selectDocs } = await import("./embeddings.select");
const { contentColumns, prepareContent } = await import(
  "~/server/notes/note-store"
);
const body = (markdown: string) => contentColumns(prepareContent({ markdown }));

describe.skipIf(!enabled)("processEmbeddingRun (database)", () => {
  db.current = enabled
    ? new PrismaClient({ datasources: { db: { url } } })
    : null;
  const prisma = () => db.current!;
  const runIds: string[] = [];
  const docIds: string[] = [];

  const makeRun = async () => {
    const run = await prisma().embeddingRun.create({
      data: { model: "mock-model", dims: 3 },
    });
    runIds.push(run.id);
    return run.id;
  };
  const makeDoc = async (markdown: string, createdAt?: Date) => {
    const doc = await prisma().doc.create({
      data: { title: "Embed test", createdAt, ...body(markdown) },
    });
    docIds.push(doc.id);
    return doc.id;
  };
  const vectorCount = (runId: string, docId: string) =>
    prisma().docEmbedding.count({ where: { runId, docId } });

  afterAll(async () => {
    if (!db.current) return;
    await prisma().embeddingRun.deleteMany({ where: { id: { in: runIds } } });
    await prisma().doc.deleteMany({ where: { id: { in: docIds } } });
    await prisma().$disconnect();
  });

  it("embeds a new note past an older empty one", async () => {
    const runId = await makeRun();
    await makeDoc("", new Date("2000-01-01"));
    const docId = await makeDoc("Some text", new Date("2000-01-02"));

    await processEmbeddingRun({ id: runId, mode: "missing", limit: 1 });

    expect(await vectorCount(runId, docId)).toBe(1);
  });

  it("embeds every stored note shape that has text, and skips empty notes", async () => {
    const runId = await makeRun();
    // Collection seed rows are HTML-only; canonical rows may have only JSON.
    const shapes = {
      markdown: { markdown: "Markdown text", html: "" },
      html: { markdown: "", html: "<p>Seed text</p>" },
      content: { markdown: "", html: "", content: body("Block text").content },
      audioText: { markdown: "", html: "", audioText: "Transcript text" },
      empty: body(""),
    };
    const ids: Record<string, string> = {};
    let day = 1;
    for (const [shape, data] of Object.entries(shapes)) {
      const createdAt = new Date(`1999-01-0${day++}`);
      const doc = await prisma().doc.create({
        data: { title: "Embed shape", createdAt, ...data },
      });
      docIds.push(doc.id);
      ids[shape] = doc.id;
    }

    await processEmbeddingRun({ id: runId, mode: "missing", limit: 5 });

    const rows = await prisma().doc.findMany({ where: { id: { in: docIds } } });
    for (const [shape, id] of Object.entries(ids)) {
      const row = rows.find((r) => r.id === id)!;
      const chunked = chunkDocs([row], undefined).chunks.length > 0;
      expect({ shape, embedded: (await vectorCount(runId, id)) > 0 }).toEqual({
        shape,
        embedded: chunked,
      });
      expect(chunked).toBe(shape !== "empty");
    }
  });

  it("removes the vectors of a note whose text was cleared", async () => {
    const runId = await makeRun();
    const docId = await makeDoc("Some text");
    await prisma().docEmbedding.create({
      data: {
        runId,
        docId,
        vector: [1, 2, 3],
        createdAt: new Date(Date.now() - 60_000),
      },
    });
    await prisma().doc.update({ where: { id: docId }, data: body("") });

    const result = await processEmbeddingRun({ id: runId, mode: "changed" });

    expect(result.remaining).toBe(0);
    expect(await vectorCount(runId, docId)).toBe(0);
  });

  it("saves no vector for a note cleared while the model ran", async () => {
    const runId = await makeRun();
    const docId = await makeDoc("Some text", new Date("1990-01-01"));
    vi.mocked(embedBatched).mockImplementationOnce(async (texts) => {
      await prisma().doc.update({ where: { id: docId }, data: body("") });
      return texts.map(() => [1, 0, 0]);
    });

    await processEmbeddingRun({ id: runId, mode: "missing", limit: 1 });

    expect(await vectorCount(runId, docId)).toBe(0);
  });

  it("waits for a write that is still committing when it saves", async () => {
    const runId = await makeRun();
    const docId = await makeDoc("Some text", new Date("1970-01-01"));
    let commit = Promise.resolve<unknown>(undefined);
    vi.mocked(embedBatched).mockImplementationOnce(async (texts) => {
      let written!: () => void;
      const updated = new Promise<void>((done) => (written = done));
      commit = prisma().$transaction(async (tx) => {
        await tx.doc.update({ where: { id: docId }, data: body("") });
        written();
        await new Promise((done) => setTimeout(done, 300));
      });
      await updated;
      return texts.map(() => [1, 0, 0]);
    });

    await processEmbeddingRun({ id: runId, mode: "missing", limit: 1 });
    await commit;

    expect(await vectorCount(runId, docId)).toBe(0);
  });

  it("embeds past a note that gives no chunks, and does not count it", async () => {
    const runId = await makeRun();
    // Block JSON with only a hard break has content but no text.
    const blank = await prisma().doc.create({
      data: {
        title: "Embed blank",
        createdAt: new Date("1980-01-01"),
        ...contentColumns(
          prepareContent({
            content: {
              type: "doc",
              content: [
                { type: "paragraph", content: [{ type: "hardBreak" }] },
              ],
            },
          }),
        ),
      },
    });
    docIds.push(blank.id);
    const docId = await makeDoc("Some text", new Date("1980-01-02"));

    await processEmbeddingRun({ id: runId, mode: "missing", limit: 1 });

    expect(await vectorCount(runId, docId)).toBe(1);
    // Other test files add notes to this database, so look only for our own.
    const next = await selectDocs({ id: runId }, "missing", 100_000);
    expect(next.map((d) => d.id)).not.toContain(blank.id);
  });

  it("gives an empty note no chunk at a one-token minimum", () => {
    const params = { CHUNK_MIN_MAX_TOKENS: { min: 1, max: 400 } };
    const doc = { id: "empty", markdown: "", html: "" };
    expect(chunkDocs([doc], params).chunks).toEqual([]);
  });

  it("reports the same remaining count on the run page as Process More", async () => {
    const runId = await makeRun();
    await makeDoc("");
    await makeDoc("Some text");

    for (const mode of ["missing", "changed"] as const) {
      // Retried, because other test files can add a note between the two counts.
      await vi.waitFor(
        async () => {
          const result = await processEmbeddingRun({
            id: runId,
            mode,
            limit: 1,
          });
          const detail = await fetchEmbeddingRun({ id: runId });
          const shown =
            mode === "missing" ? detail?.remaining : detail?.changedEligible;
          expect(shown).toBe(result.remaining);
        },
        { timeout: 4000 },
      );
    }
  });
});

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

const { processEmbeddingRun } = await import("./embeddings.server");
const { fetchEmbeddingRun } = await import("./embeddings.queries");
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

  it("reports the same remaining count on the run page as Process More", async () => {
    const runId = await makeRun();
    await makeDoc("");
    await makeDoc("Some text");

    for (const mode of ["missing", "changed"] as const) {
      const result = await processEmbeddingRun({ id: runId, mode, limit: 1 });
      const detail = await fetchEmbeddingRun({ id: runId });
      const shown =
        mode === "missing" ? detail?.remaining : detail?.changedEligible;
      expect(shown).toBe(result.remaining);
    }
  });
});

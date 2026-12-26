import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  testDatabaseEnabled as enabled,
  testDatabaseUrl as url,
} from "~/test/database";

// The byte reader must give back exactly the numbers that are stored, for
// every reader: the search index and the three UMAP reads. The rows are
// written as text, because a Prisma `Float[]` write keeps only 16 digits.

const { client: db } = vi.hoisted(() => ({
  client: { current: null as PrismaClient | null },
}));
vi.mock("~/server/db", () => ({
  get prisma() {
    return db.current;
  },
}));

const { loadUmapVectors, readDocVectors } = await import("./doc-vectors");

describe.skipIf(!enabled)("stored vectors (database)", () => {
  db.current = enabled
    ? new PrismaClient({ datasources: { db: { url } } })
    : null;
  const prisma = () => db.current!;
  const runId = `vectors-test-${Date.now()}`;
  const edge = [0.1, -0.006929283495992422, 2.2250738585072014e-308, -1.7976931348623157e308, 0];
  // 230 rows cross two page ends; each vector differs.
  const stored = Array.from({ length: 230 }, (_, i) => ({
    id: `${runId}-${String(i).padStart(3, "0")}`,
    vector: i === 7 ? [] : i === 8 ? edge : [i / 7, -(i + 1) * 1e-9, Math.sqrt(i)],
  }));

  afterAll(async () => {
    if (!db.current) return;
    await prisma().embeddingRun.deleteMany({ where: { id: runId } });
    await prisma().doc.deleteMany({ where: { id: { startsWith: runId } } });
    await prisma().$disconnect();
  });

  it("reads what was stored, in the order asked, for both readers", async () => {
    const start = Date.now();
    await prisma().embeddingRun.create({
      data: { id: runId, model: "test", dims: 3 },
    });
    await prisma().doc.createMany({
      data: stored.map(({ id }) => ({ id, title: id, markdown: "", html: "" })),
    });
    await prisma().$executeRaw`
      INSERT INTO "DocEmbedding" ("id", "runId", "docId", "vector", "createdAt")
      SELECT t.id, ${runId}, t.id, t.vector::double precision[], t.at
      FROM unnest(
        ${stored.map((row) => row.id)}::text[],
        ${stored.map((row) => `{${row.vector.join(",")}}`)}::text[],
        ${stored.map((_, i) => new Date(start + i))}::timestamp[]
      ) AS t(id, vector, at)`;

    const asked = [...stored].reverse();
    const read = [];
    for await (const rows of readDocVectors([
      "no-such-row",
      ...asked.map((row) => row.id),
    ])) {
      read.push(...rows);
    }
    expect(read.map((row) => [row.id, row.docId, Array.from(row.vector)])).toEqual(
      asked.map((row) => [row.id, row.id, row.vector]),
    );

    expect(await loadUmapVectors({ runId })).toEqual(
      stored.map((row) => ({ docId: row.id, vector: row.vector })),
    );
  });
});
